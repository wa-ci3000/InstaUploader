require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { db, dataDir } = require('./db');
const { hashToken, secretsEqual } = require('./security');
const {
  createAuthorizationUrl,
  createOAuthState,
  consumeOAuthState,
  exchangeAuthorizationCode,
  getInstagramStatus,
  publishImagePost
} = require('./instagram');

const app = express();
const port = Number(process.env.PORT || 3000);
const mediaDir = process.env.MEDIA_DIR || path.join(dataDir, 'media');
fs.mkdirSync(mediaDir, { recursive: true });

if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '1mb' }));
app.use('/media', express.static(mediaDir, { index: false, dotfiles: 'deny', maxAge: '1d' }));

const pairingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
const connectLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
const publishLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/wav', 'audio/x-wav'];
    if (!allowed.includes(file.mimetype)) return callback(new Error('Dateityp nicht erlaubt.'));
    callback(null, true);
  }
});

function requireDevice(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Gerät nicht gekoppelt. Bitte kopple die App erneut.' });
  const tokenHash = hashToken(token);
  const device = db.prepare('SELECT token_hash, device_name FROM devices WHERE token_hash = ?').get(tokenHash);
  if (!device) return res.status(401).json({ error: 'Geräte-Token ist ungültig. Bitte kopple die App erneut.' });
  db.prepare('UPDATE devices SET last_seen_at = ? WHERE token_hash = ?').run(Math.floor(Date.now() / 1000), tokenHash);
  req.device = device;
  next();
}

function publicBaseUrl() {
  const value = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  if (!value) throw new Error('PUBLIC_BASE_URL ist nicht konfiguriert.');
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error('PUBLIC_BASE_URL muss HTTPS verwenden.');
  }
  return value;
}

async function openAiJson(pathname, init) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY ist auf dem Backend nicht konfiguriert.');
  const response = await fetch('https://api.openai.com' + pathname, {
    ...init,
    headers: { Authorization: 'Bearer ' + key, ...(init.headers || {}) },
    signal: AbortSignal.timeout(90000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload.error && payload.error.message ? payload.error.message : 'OpenAI-Anfrage fehlgeschlagen (' + response.status + ').';
    throw new Error(message);
  }
  return payload;
}

function htmlPage(title, message, success) {
  const safeTitle = String(title).replace(/[&<>"]/g, '');
  const safeMessage = String(message).replace(/[&<>"]/g, '');
  const color = success ? '#16804a' : '#b43d34';
  return '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + safeTitle + '</title><body style="font-family:system-ui;background:#101216;color:#f6f5f2;display:grid;place-items:center;min-height:90vh;padding:24px">' +
    '<main style="max-width:480px;background:#1b2027;border-radius:20px;padding:28px;text-align:center">' +
    '<div style="font-size:12px;letter-spacing:2px;color:#ff765e;font-weight:800">INST AUPLOADER</div>' +
    '<h1>' + safeTitle + '</h1><p style="line-height:1.6;color:#bbc4ce">' + safeMessage + '</p>' +
    '<p style="color:' + color + ';font-weight:700">' + (success ? 'Verknüpfung erfolgreich' : 'Verknüpfung nicht abgeschlossen') + '</p>' +
    (success ? '<a href="instauploader://instagram-connected" style="display:inline-block;background:#ff765e;color:#171717;text-decoration:none;padding:13px 18px;border-radius:12px;font-weight:800">Zurück zur App</a>' : '') +
    '</main></body></html>';
}

app.get('/health', (req, res) => res.json({ ok: true, service: 'instauploader-api' }));

app.post('/api/pair', pairingLimiter, (req, res) => {
  const configuredCode = process.env.APP_PAIRING_CODE || '';
  if (configuredCode.length < 16) return res.status(503).json({ error: 'APP_PAIRING_CODE ist auf dem Backend nicht ausreichend sicher konfiguriert.' });
  const supplied = String(req.body && req.body.pairingCode || '');
  if (!secretsEqual(supplied, configuredCode)) return res.status(403).json({ error: 'Pairing-Code ist nicht korrekt.' });

  const deviceToken = crypto.randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const deviceName = String(req.body.deviceName || 'InstaUploader').slice(0, 80);
  db.prepare('INSERT INTO devices (token_hash, device_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(deviceToken), deviceName, now, now);
  res.status(201).json({ deviceToken });
});

app.get('/api/instagram/status', requireDevice, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const status = await getInstagramStatus();
  res.json(status);
});

app.post('/api/instagram/connect', requireDevice, connectLimiter, (req, res) => {
  const state = createOAuthState();
  res.json({ authorizationUrl: createAuthorizationUrl(state) });
});

app.get('/auth/instagram/callback', async (req, res) => {
  const state = String(req.query.state || '');
  const code = String(req.query.code || '').replace(/#_$/, '');
  const providerError = String(req.query.error_description || req.query.error || '');
  if (!state || !consumeOAuthState(state)) {
    return res.status(400).type('html').send(htmlPage('Login abgelaufen', 'Der Instagram-Login ist ungültig oder älter als 15 Minuten. Starte die Verknüpfung in der App erneut.', false));
  }
  if (providerError || !code) {
    return res.status(400).type('html').send(htmlPage('Login abgebrochen', providerError || 'Instagram hat keinen Autorisierungscode zurückgegeben.', false));
  }
  try {
    const account = await exchangeAuthorizationCode(code);
    res.type('html').send(htmlPage('Instagram ist verbunden', 'Das Konto @' + account.username + ' wurde sicher mit InstaUploader verknüpft. Kehre zur App zurück.', true));
  } catch (error) {
    res.status(502).type('html').send(htmlPage('Verknüpfung fehlgeschlagen', error.message || 'Instagram konnte nicht verbunden werden.', false));
  }
});

app.post('/api/media', requireDevice, upload.single('photo'), async (req, res) => {
  if (!req.file || !req.file.mimetype.startsWith('image/')) return res.status(400).json({ error: 'Bitte ein Bild hochladen.' });
  const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const extension = extensions[req.file.mimetype];
  if (!extension) return res.status(415).json({ error: 'Nur JPEG, PNG oder WebP werden unterstützt.' });
  const filename = crypto.randomUUID() + '.' + extension;
  await fs.promises.writeFile(path.join(mediaDir, filename), req.file.buffer, { flag: 'wx', mode: 0o640 });
  res.status(201).json({ mediaUrl: publicBaseUrl() + '/media/' + filename });
});

app.post('/api/caption', requireDevice, upload.single('audio'), async (req, res) => {
  if (!req.file || !req.file.mimetype.startsWith('audio/')) return res.status(400).json({ error: 'Bitte eine Sprachnachricht aufnehmen.' });
  const form = new FormData();
  form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname || 'voice-note.m4a');
  form.append('model', process.env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-4o-mini-transcribe');
  form.append('language', 'de');

  const transcription = await openAiJson('/v1/audio/transcriptions', { method: 'POST', body: form });
  const transcript = String(transcription.text || '').trim();
  if (!transcript) return res.status(422).json({ error: 'In der Aufnahme wurde keine verständliche Sprache erkannt.' });

  const completion = await openAiJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_TEXT_MODEL || 'gpt-4.1-mini',
      temperature: 0.6,
      max_completion_tokens: 260,
      messages: [
        {
          role: 'system',
          content: 'Du bist eine sorgfältige deutschsprachige Social-Media-Redaktion. Formuliere aus der gesprochenen Notiz eine kurze, natürliche Instagram-Caption mit 1 bis 3 Sätzen. Fasse zusammen, erfinde keine Fakten und übertreibe nicht. Verwende höchstens wenige passende Emojis. Ergänze nur dann 1 bis 3 relevante Hashtags, wenn sie sich natürlich anbieten. Gib ausschließlich die fertige Caption ohne Einleitung oder Anführungszeichen zurück.'
        },
        { role: 'user', content: 'Bitte erstelle einen kurzen Instagram-Post aus dieser Sprachnotiz:\n\n' + transcript }
      ]
    })
  });
  const caption = String(completion.choices && completion.choices[0] && completion.choices[0].message && completion.choices[0].message.content || '').trim();
  if (!caption) return res.status(502).json({ error: 'Das Textmodell hat keinen Caption-Text zurückgegeben.' });
  res.json({ transcript, caption });
});

app.post('/api/instagram/publish', requireDevice, publishLimiter, async (req, res) => {
  const caption = String(req.body && req.body.caption || '').trim();
  const mediaUrl = String(req.body && req.body.mediaUrl || '');
  if (!caption) return res.status(400).json({ error: 'Die Caption darf nicht leer sein.' });
  if (caption.length > 2200) return res.status(400).json({ error: 'Die Caption darf maximal 2.200 Zeichen enthalten.' });

  let parsed;
  try {
    parsed = new URL(mediaUrl);
    const publicUrl = new URL(publicBaseUrl());
    if (parsed.origin !== publicUrl.origin || !parsed.pathname.startsWith('/media/')) {
      return res.status(400).json({ error: 'Es kann nur ein zuvor in diese InstaUploader-Instanz hochgeladenes Bild veröffentlicht werden.' });
    }
  } catch {
    return res.status(400).json({ error: 'Die Medien-URL ist ungültig.' });
  }
  const filename = path.basename(parsed.pathname);
  if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename) || !fs.existsSync(path.join(mediaDir, filename))) {
    return res.status(404).json({ error: 'Das hochgeladene Bild wurde nicht gefunden.' });
  }

  const result = await publishImagePost(mediaUrl, caption);
  res.status(201).json(result);
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Die Datei ist größer als 20 MB.' });
  }
  if (error.message === 'Dateityp nicht erlaubt.') return res.status(415).json({ error: error.message });
  const status = Number(error.status || error.statusCode || 500);
  if (status >= 500) console.error('[instauploader]', error.message);
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: error.message || 'Interner Serverfehler.' });
});

app.listen(port, '0.0.0.0', () => {
  console.log('InstaUploader API listening on port ' + port);
});
