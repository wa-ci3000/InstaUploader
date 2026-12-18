const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'instauploader.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(
  'CREATE TABLE IF NOT EXISTS devices (' +
    'token_hash TEXT PRIMARY KEY, ' +
    'device_name TEXT NOT NULL, ' +
    'created_at INTEGER NOT NULL, ' +
    'last_seen_at INTEGER NOT NULL' +
  ');' +
  'CREATE TABLE IF NOT EXISTS oauth_states (' +
    'state TEXT PRIMARY KEY, ' +
    'created_at INTEGER NOT NULL' +
  ');' +
  'CREATE TABLE IF NOT EXISTS instagram_account (' +
    'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
    'ig_user_id TEXT NOT NULL, ' +
    'username TEXT NOT NULL, ' +
    'access_token_enc TEXT NOT NULL, ' +
    'token_issued_at INTEGER NOT NULL, ' +
    'expires_at INTEGER NOT NULL, ' +
    'connected_at INTEGER NOT NULL' +
  ');'
);

module.exports = { db, dataDir };
