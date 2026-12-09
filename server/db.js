import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH, ensureDataDirs } from "./config.js";

let db = null;

/**
 * Session tokens are bearer credentials, so only their SHA-256 digest is kept
 * at rest. A leaked database or backup then cannot be replayed as a login.
 * Tokens carry 256 bits of entropy, which makes a fast hash sufficient.
 */
export function hashSessionToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

const SESSION_HASH_LENGTH = 64;

function hashLegacySessionTokens(database) {
  // Earlier versions stored the raw 43-character token. Hash those in place so
  // existing sign-ins keep working; digests are 64 hex characters, so this is
  // safe to run on every boot.
  const legacy = database
    .prepare("SELECT token FROM sessions WHERE length(token) <> ?")
    .all(SESSION_HASH_LENGTH);
  if (legacy.length === 0) return;

  const update = database.prepare("UPDATE sessions SET token = ? WHERE token = ?");
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const { token } of legacy) update.run(hashSessionToken(token), token);
    database.exec("COMMIT");
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_lower TEXT NOT NULL UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    color TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    visibility TEXT NOT NULL DEFAULT 'workspace',
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);

  CREATE TABLE IF NOT EXISTS folder_access (
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (folder_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_folder_access_user ON folder_access(user_id);

  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    visibility TEXT NOT NULL DEFAULT 'inherit',
    public_share INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id);
  CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(updated_at);

  CREATE TABLE IF NOT EXISTS document_access (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_document_access_user ON document_access(user_id);

  CREATE TABLE IF NOT EXISTS document_images (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    extension TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_document_images_document ON document_images(document_id);

  CREATE TABLE IF NOT EXISTS document_search (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    content TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

export function getDb() {
  if (db) return db;

  ensureDataDirs();
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
  `);
  db.exec(SCHEMA);

  // Add columns/indexes introduced after the first schema revision.
  const userColumns = db.prepare("PRAGMA table_info(users)").all();
  if (!userColumns.some((column) => column.name === "is_admin")) {
    db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
  }
  if (!userColumns.some((column) => column.name === "is_disabled")) {
    db.exec("ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0");
  }

  const documentColumns = db.prepare("PRAGMA table_info(documents)").all();
  if (!documentColumns.some((column) => column.name === "visibility")) {
    db.exec(
      "ALTER TABLE documents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'workspace'",
    );
  }
  if (!documentColumns.some((column) => column.name === "public_share")) {
    db.exec(
      "ALTER TABLE documents ADD COLUMN public_share INTEGER NOT NULL DEFAULT 0",
    );
  }

  const folderColumns = db.prepare("PRAGMA table_info(folders)").all();
  if (!folderColumns.some((column) => column.name === "visibility")) {
    db.exec(
      "ALTER TABLE folders ADD COLUMN visibility TEXT NOT NULL DEFAULT 'workspace'",
    );
  }

  // Self-signup is on until an administrator turns it off.
  db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES ('self_signup_enabled', 'true')",
  ).run();

  // Expired sessions are worthless and cheap to clear at boot.
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  hashLegacySessionTokens(db);
  return db;
}

export function closeDb() {
  if (!db) return;
  try {
    db.close();
  } finally {
    db = null;
  }
}

export function toUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    color: row.color,
    isAdmin: Boolean(row.is_admin),
    disabled: Boolean(row.is_disabled),
    createdAt: row.created_at,
  };
}

export function getSelfSignupEnabled(db = getDb()) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'self_signup_enabled'").get();
  return row?.value !== "false";
}

export function setSelfSignupEnabled(enabled, db = getDb()) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('self_signup_enabled', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(enabled ? "true" : "false");
  return Boolean(enabled);
}

/**
 * Adds or refreshes the text workspace search matches against. Documents written
 * before the index existed are filled in lazily by the search route.
 */
export function indexDocumentText(documentId, content, db = getDb()) {
  db.prepare(
    `INSERT INTO document_search (document_id, content) VALUES (?, ?)
     ON CONFLICT(document_id) DO UPDATE SET content = excluded.content`,
  ).run(documentId, content);
}

export function toFolder(row) {
  if (!row) return null;
  const folder = {
    id: row.id,
    name: row.name,
    parentId: row.parent_id ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    visibility: row.visibility === "restricted" ? "restricted" : "workspace",
  };
  if (row.can_manage !== undefined && row.can_manage !== null) {
    folder.canManage = Boolean(row.can_manage);
  }
  return folder;
}

export function toDocument(row) {
  if (!row) return null;
  const document = {
    id: row.id,
    title: row.title,
    folderId: row.folder_id ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    visibility:
      row.visibility === "restricted" || row.visibility === "inherit"
        ? row.visibility
        : "workspace",
  };
  if (row.can_manage !== undefined && row.can_manage !== null) {
    document.canManage = Boolean(row.can_manage);
  }
  return document;
}
