const crypto = require('node:crypto');
const { db } = require('./db');
const { encryptToken, decryptToken } = require('./security');

const SCOPES = 'instagram_business_basic,instagram_business_content_publish';

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error('Server configuration is missing ' + name + '.');
  return value;
}

function apiVersion() {
  const version = process.env.META_API_VERSION || 'v25.0';
  if (!/^v\d+\.\d+$/.test(version)) throw new Error('META_API_VERSION must look like v25.0.');
  return version;
}

function readGraphJson(response, payload) {
  if (!response.ok || payload.error) {
    const message = payload.error && payload.error.message ? payload.error.message : 'Instagram API request failed (' + response.status + ').';
    throw new Error(message);
  }
  return payload;
}

async function graphRequest(path, method, params, accessToken) {
  const url = new URL('https://graph.instagram.com/' + apiVersion() + '/' + path);
  const values = new URLSearchParams({ ...(params || {}), access_token: accessToken });
  const response = await fetch(method === 'POST' ? url : new URL(url.toString() + '?' + values.toString()), {
    method: method || 'GET',
    headers: method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
    body: method === 'POST' ? values.toString() : undefined,
    signal: AbortSignal.timeout(30000)
  });
  const payload = await response.json().catch(() => ({}));
  return readGraphJson(response, payload);
}

function createAuthorizationUrl(state) {
  const url = new URL('https://www.instagram.com/oauth/authorize');
  url.searchParams.set('client_id', requiredEnv('INSTAGRAM_APP_ID'));
  url.searchParams.set('redirect_uri', requiredEnv('INSTAGRAM_REDIRECT_URI'));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('state', state);
  url.searchParams.set('enable_fb_login', '0');
  url.searchParams.set('force_authentication', '1');
  return url.toString();
}

function createOAuthState() {
  const state = crypto.randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  db.prepare('DELETE FROM oauth_states WHERE created_at < ?').run(now - 900);
  db.prepare('INSERT INTO oauth_states (state, created_at) VALUES (?, ?)').run(state, now);
  return state;
}

function consumeOAuthState(state) {
  const now = Math.floor(Date.now() / 1000);
  const row = db.prepare('SELECT created_at FROM oauth_states WHERE state = ?').get(state);
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  return Boolean(row && now - row.created_at <= 900);
}

async function exchangeAuthorizationCode(code) {
  const form = new URLSearchParams({
    client_id: requiredEnv('INSTAGRAM_APP_ID'),
    client_secret: requiredEnv('INSTAGRAM_APP_SECRET'),
    grant_type: 'authorization_code',
    redirect_uri: requiredEnv('INSTAGRAM_REDIRECT_URI'),
    code
  });
  const response = await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(30000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    throw new Error(payload.error_message || payload.error_description || 'Instagram authorization-code exchange failed.');
  }

  const longLivedUrl = new URL('https://graph.instagram.com/access_token');
  longLivedUrl.searchParams.set('grant_type', 'ig_exchange_token');
  longLivedUrl.searchParams.set('client_secret', requiredEnv('INSTAGRAM_APP_SECRET'));
  longLivedUrl.searchParams.set('access_token', payload.access_token);
  const longResponse = await fetch(longLivedUrl, { signal: AbortSignal.timeout(30000) });
  const longPayload = await longResponse.json().catch(() => ({}));
  if (!longResponse.ok || !longPayload.access_token) {
    throw new Error(longPayload.error && longPayload.error.message ? longPayload.error.message : 'Could not exchange the Instagram token for a long-lived token.');
  }

  const meUrl = new URL('https://graph.instagram.com/' + apiVersion() + '/me');
  meUrl.searchParams.set('fields', 'user_id,username');
  meUrl.searchParams.set('access_token', longPayload.access_token);
  const meResponse = await fetch(meUrl, { signal: AbortSignal.timeout(30000) });
  const me = await meResponse.json().catch(() => ({}));
  if (!meResponse.ok || !me.username || !(me.user_id || me.id)) {
    throw new Error(me.error && me.error.message ? me.error.message : 'Could not read the connected Instagram professional account.');
  }

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + Number(longPayload.expires_in || 5184000);
  db.prepare(
    'INSERT INTO instagram_account (id, ig_user_id, username, access_token_enc, token_issued_at, expires_at, connected_at) ' +
    'VALUES (1, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET ig_user_id = excluded.ig_user_id, username = excluded.username, ' +
    'access_token_enc = excluded.access_token_enc, token_issued_at = excluded.token_issued_at, ' +
    'expires_at = excluded.expires_at, connected_at = excluded.connected_at'
  ).run(String(me.user_id || me.id), me.username, encryptToken(longPayload.access_token), now, expiresAt, now);

  return { username: me.username };
}

async function getAccountForApi() {
  const account = db.prepare('SELECT * FROM instagram_account WHERE id = 1').get();
  if (!account) return null;

  const now = Math.floor(Date.now() / 1000);
  let accessToken = decryptToken(account.access_token_enc);
  if (account.expires_at <= now) {
    throw new Error('Das Instagram-Token ist abgelaufen. Bitte verbinde das Konto erneut.');
  }

  if (account.expires_at - now < 14 * 86400 && now - account.token_issued_at > 86400) {
    const refreshUrl = new URL('https://graph.instagram.com/refresh_access_token');
    refreshUrl.searchParams.set('grant_type', 'ig_refresh_token');
    refreshUrl.searchParams.set('access_token', accessToken);
    const response = await fetch(refreshUrl, { signal: AbortSignal.timeout(30000) });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.access_token) {
      accessToken = payload.access_token;
      const refreshedAt = Math.floor(Date.now() / 1000);
      db.prepare('UPDATE instagram_account SET access_token_enc = ?, token_issued_at = ?, expires_at = ? WHERE id = 1')
        .run(encryptToken(accessToken), refreshedAt, refreshedAt + Number(payload.expires_in || 5184000));
    }
  }

  return { igUserId: account.ig_user_id, username: account.username, accessToken };
}

async function getInstagramStatus() {
  const account = await getAccountForApi();
  if (!account) return { connected: false };
  return { connected: true, username: account.username };
}

async function publishImagePost(mediaUrl, caption) {
  const account = await getAccountForApi();
  if (!account) throw new Error('Es ist noch kein Instagram-Konto verbunden.');
  if (caption.length > 2200) throw new Error('Die Instagram-Caption darf maximal 2.200 Zeichen enthalten.');

  const container = await graphRequest(account.igUserId + '/media', 'POST', {
    image_url: mediaUrl,
    caption
  }, account.accessToken);
  if (!container.id) throw new Error('Instagram hat keinen Medien-Container zurückgegeben.');

  let finished = false;
  let lastStatus = '';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await graphRequest(String(container.id), 'GET', { fields: 'status_code,status' }, account.accessToken);
    lastStatus = status.status || '';
    if (status.status_code === 'FINISHED') {
      finished = true;
      break;
    }
    if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') {
      throw new Error('Instagram konnte das Bild nicht verarbeiten: ' + (status.status || status.status_code));
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!finished) throw new Error('Instagram hat die Bildverarbeitung nicht rechtzeitig abgeschlossen: ' + lastStatus);

  const published = await graphRequest(account.igUserId + '/media_publish', 'POST', {
    creation_id: String(container.id)
  }, account.accessToken);
  if (!published.id) throw new Error('Instagram hat keine Beitrags-ID zurückgegeben.');

  let permalink;
  try {
    const details = await graphRequest(String(published.id), 'GET', { fields: 'permalink' }, account.accessToken);
    permalink = details.permalink;
  } catch {
    // Publishing succeeded; a permalink lookup is optional.
  }
  return { id: String(published.id), permalink };
}

module.exports = { createAuthorizationUrl, createOAuthState, consumeOAuthState, exchangeAuthorizationCode, getInstagramStatus, publishImagePost };
