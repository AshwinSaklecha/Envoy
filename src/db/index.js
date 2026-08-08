import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encrypt, decrypt, loadKey } from './crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(__dirname, '..', '..', 'data', 'envoy.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  phone       TEXT PRIMARY KEY,
  name        TEXT,
  address     TEXT,
  encrypted_data TEXT,              -- AES-256-GCM blob for any sensitive field
  language    TEXT,
  extra       TEXT,                 -- JSON blob for arbitrary preferences
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS actions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  phone        TEXT REFERENCES profiles(phone),
  type         TEXT NOT NULL,       -- e.g. 'booking', 'cancellation', 'search', 'form_submit'
  reference_no TEXT,
  summary      TEXT,
  details      TEXT,                -- JSON blob for extra data
  created_at   TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_actions_phone ON actions(phone);

-- Every tool call + consent turn, for the audit trail.
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  phone      TEXT,
  session_id TEXT,
  event      TEXT,                -- e.g. 'tool_call', 'consent', 'submit'
  detail     TEXT,                -- PII-redacted JSON string
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_phone ON audit_log(phone);
`;

/**
 * Open (and migrate) the database. Pass ':memory:' for tests.
 * @param {object} opts
 * @param {string} [opts.path]           file path or ':memory:'
 * @param {string} [opts.encryptionKey]  raw key string; required for encrypted fields
 */
export function openDb({ path: dbPath = DEFAULT_DB_PATH, encryptionKey } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  const key = encryptionKey ? loadKey(encryptionKey) : null;
  function requireKey() {
    if (!key) throw new Error('Encryption key required for encrypted field operations');
    return key;
  }

  const stmts = {
    getProfile: db.prepare('SELECT * FROM profiles WHERE phone = ?'),
    insertProfile: db.prepare(
      `INSERT INTO profiles (phone, name, address, encrypted_data, language, extra)
       VALUES (@phone, @name, @address, @encrypted_data, @language, @extra)`
    ),
    updateProfile: db.prepare(
      `UPDATE profiles SET
         name = COALESCE(@name, name),
         address = COALESCE(@address, address),
         encrypted_data = COALESCE(@encrypted_data, encrypted_data),
         language = COALESCE(@language, language),
         extra = COALESCE(@extra, extra),
         updated_at = datetime('now')
       WHERE phone = @phone`
    ),
    insertAction: db.prepare(
      `INSERT INTO actions (phone, type, reference_no, summary, details)
       VALUES (@phone, @type, @reference_no, @summary, @details)`
    ),
    listActions: db.prepare(
      'SELECT * FROM actions WHERE phone = ? ORDER BY created_at DESC'
    ),
    insertAudit: db.prepare(
      `INSERT INTO audit_log (phone, session_id, event, detail)
       VALUES (@phone, @session_id, @event, @detail)`
    ),
  };

  /** Public-safe profile view. */
  function shapeProfile(row) {
    if (!row) return null;
    let maskedData = null;
    if (row.encrypted_data && key) {
      try {
        const raw = decrypt(row.encrypted_data, key);
        maskedData = raw.length > 4 ? '****' + raw.slice(-4) : '****';
      } catch {
        maskedData = '(encrypted)';
      }
    }
    return {
      phone: row.phone,
      name: row.name,
      address: row.address,
      language: row.language,
      hasEncryptedData: Boolean(row.encrypted_data),
      maskedData,
      extra: row.extra ? JSON.parse(row.extra) : null,
      actions: stmts.listActions.all(row.phone).map((a) => ({
        type: a.type,
        reference_no: a.reference_no,
        summary: a.summary,
        details: a.details ? JSON.parse(a.details) : null,
        created_at: a.created_at,
      })),
      created_at: row.created_at,
    };
  }

  return {
    raw: db,

    getProfile(phone) {
      return shapeProfile(stmts.getProfile.get(phone));
    },

    /**
     * Insert or update a profile. Sensitive fields are encrypted at rest.
     * Returns the public-safe profile.
     */
    upsertProfile(phone, fields = {}) {
      const existing = stmts.getProfile.get(phone);
      const encrypted_data =
        fields.sensitiveId != null && fields.sensitiveId !== ''
          ? encrypt(String(fields.sensitiveId).replace(/\D/g, ''), requireKey())
          : null;
      const params = {
        phone,
        name: fields.name ?? null,
        address: fields.address ?? null,
        encrypted_data,
        language: fields.language ?? null,
        extra: fields.extra ? JSON.stringify(fields.extra) : null,
      };
      if (existing) {
        stmts.updateProfile.run(params);
      } else {
        stmts.insertProfile.run(params);
      }
      return shapeProfile(stmts.getProfile.get(phone));
    },

    /** Decrypt stored sensitive data — only call when explicitly needed. */
    getDecryptedData(phone) {
      const row = stmts.getProfile.get(phone);
      if (!row?.encrypted_data) return null;
      return decrypt(row.encrypted_data, requireKey());
    },

    addAction(phone, record = {}) {
      const info = stmts.insertAction.run({
        phone,
        type: record.type ?? 'general',
        reference_no: record.reference_no ?? null,
        summary: record.summary ?? null,
        details: record.details ? JSON.stringify(record.details) : null,
      });
      return { id: Number(info.lastInsertRowid), ...record };
    },

    listActions(phone) {
      return stmts.listActions.all(phone);
    },

    audit({ phone = null, sessionId = null, event, detail = null }) {
      stmts.insertAudit.run({
        phone,
        session_id: sessionId,
        event,
        detail: detail ? JSON.stringify(detail) : null,
      });
    },

    close() {
      db.close();
    },
  };
}
