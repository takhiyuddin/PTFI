"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = path.join(__dirname, "..", "data");
const REPORTS_DIR = path.join(DATA_DIR, "reports");
const BACKUPS_DIR = path.join(DATA_DIR, "backups");
const DB_PATH = process.env.PTFI_DB_PATH || path.join(DATA_DIR, "ptfi.db");

/**
 * Initialize SQLite database and create schema tables if missing.
 * @returns {DatabaseSync}
 */
function openDatabase() {
  if (DB_PATH !== ":memory:") {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  }
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      emp_id TEXT NOT NULL UNIQUE,
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      initials TEXT NOT NULL,
      pages_json TEXT NOT NULL,
      areas_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      ip TEXT DEFAULT '',
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS webauthn_credentials (
      cred_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      public_key_pem TEXT NOT NULL,
      alg INTEGER NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      device_label TEXT NOT NULL DEFAULT 'Platform Authenticator',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      challenge_id TEXT PRIMARY KEY,
      challenge TEXT NOT NULL,
      username TEXT,
      kind TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv_state (
      k TEXT PRIMARY KEY,
      v_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_snapshots (
      shift_key TEXT PRIMARY KEY,
      area TEXT NOT NULL,
      day_num INTEGER NOT NULL,
      shift_type TEXT NOT NULL,
      factor REAL NOT NULL,
      supervisor TEXT NOT NULL,
      alert_json TEXT,
      safety_json TEXT NOT NULL,
      ecology_json TEXT NOT NULL,
      mill_json TEXT NOT NULL,
      portsite_json TEXT NOT NULL,
      block_flags_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS personnel_roster (
      emp_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      area TEXT NOT NULL,
      block_id TEXT NOT NULL,
      level_idx INTEGER NOT NULL,
      rfid_tag TEXT NOT NULL,
      rfid_zone TEXT NOT NULL,
      kimper_valid TEXT NOT NULL,
      fatigue_score INTEGER NOT NULL DEFAULT 12,
      status TEXT NOT NULL DEFAULT 'on-site',
      last_seen INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id TEXT PRIMARY KEY,
      unit_id TEXT NOT NULL,
      area TEXT NOT NULL,
      priority TEXT NOT NULL,
      wo_type TEXT NOT NULL,
      title TEXT NOT NULL,
      parts TEXT NOT NULL DEFAULT '',
      technician TEXT NOT NULL DEFAULT '',
      eta_hours REAL NOT NULL DEFAULT 4,
      smu_hours INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blasts (
      id TEXT PRIMARY KEY,
      area TEXT NOT NULL,
      block_id TEXT NOT NULL,
      scheduled_time TEXT NOT NULL,
      clearance_m INTEGER NOT NULL DEFAULT 150,
      holes INTEGER NOT NULL DEFAULT 24,
      charge_kg INTEGER NOT NULL DEFAULT 420,
      status TEXT NOT NULL DEFAULT 'planned',
      updated_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      area TEXT NOT NULL,
      day_num INTEGER NOT NULL,
      shift_type TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      block_id TEXT DEFAULT '',
      tarp_level INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open',
      reported_by TEXT NOT NULL,
      ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      area TEXT NOT NULL,
      obj TEXT NOT NULL,
      from_val TEXT NOT NULL,
      to_val TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      denied INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      sender TEXT NOT NULL,
      role TEXT NOT NULL,
      area TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_reports_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      files_json TEXT NOT NULL,
      manual INTEGER NOT NULL DEFAULT 0,
      err TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS telemetry_ingest_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      source TEXT NOT NULL,
      sensor_type TEXT NOT NULL,
      area TEXT NOT NULL,
      target_id TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'accepted'
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      data_b64 TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_entity
      ON attachments(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      channel TEXT NOT NULL,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      ok INTEGER NOT NULL DEFAULT 1,
      detail TEXT NOT NULL DEFAULT ''
    );
  `);
  return db;
}

/**
 * Hash a password using scrypt with a random 16-byte salt.
 * @param {string} password
 * @returns {string}
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

/**
 * Verify a password against a stored scrypt `salt:hash` string in constant time.
 * @param {string} password
 * @param {string} stored
 * @returns {boolean}
 */
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, expectedHex] = stored.split(":");
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Hash a raw bearer/cookie token for storage.
 * @param {string} raw
 * @returns {string}
 */
function hashToken(raw) {
  return crypto.createHash("sha256").update(String(raw)).digest("hex");
}

/**
 * Map a database user row to its public API representation.
 * @param {object} row
 * @returns {object|null}
 */
function publicUser(row) {
  if (!row) return null;
  return {
    empId: row.emp_id,
    user: row.username,
    name: row.name,
    role: row.role,
    initials: row.initials,
    pages: JSON.parse(row.pages_json),
    areas: JSON.parse(row.areas_json),
    active: Boolean(row.active),
  };
}

/**
 * Get a JSON value from kv_state or return fallback.
 * @param {DatabaseSync} db
 * @param {string} key
 * @param {*} fallback
 */
function getKV(db, key, fallback) {
  const row = db.prepare("SELECT v_json FROM kv_state WHERE k = ?").get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.v_json);
  } catch {
    return fallback;
  }
}

/**
 * Upsert a JSON value in kv_state.
 * @param {DatabaseSync} db
 * @param {string} key
 * @param {*} value
 */
function setKV(db, key, value) {
  db.prepare(
    "INSERT INTO kv_state (k, v_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v_json = excluded.v_json, updated_at = excluded.updated_at",
  ).run(key, JSON.stringify(value), Date.now());
}

module.exports = {
  DATA_DIR,
  REPORTS_DIR,
  BACKUPS_DIR,
  DB_PATH,
  openDatabase,
  hashPassword,
  verifyPassword,
  hashToken,
  publicUser,
  getKV,
  setKV,
};
