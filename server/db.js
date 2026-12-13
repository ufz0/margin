import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH, ensureDataDirs } from "./config.js";
import { hasAvatar } from "./avatars.js";
import { readDocumentText } from "./ydoc.js";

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
    must_change_password INTEGER NOT NULL DEFAULT 0,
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

  CREATE TABLE IF NOT EXISTS user_document_pins (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, document_id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_document_pins_user ON user_document_pins(user_id, pinned_at DESC);

  CREATE TABLE IF NOT EXISTS user_folder_pins (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, folder_id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_folder_pins_user ON user_folder_pins(user_id, pinned_at DESC);

  CREATE TABLE IF NOT EXISTS document_images (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    extension TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_document_images_document ON document_images(document_id);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

/**
 * The search index covers the title and body text of every document, so a query
 * is answered from the index instead of by reading every document. Being an FTS5
 * table, it cannot inherit the ON DELETE CASCADE behaviour of `documents`, so the
 * code that creates, renames or deletes a document maintains the row instead.
 */
const SEARCH_INDEX_SCHEMA = `
  CREATE VIRTUAL TABLE IF NOT EXISTS document_search USING fts5(
    document_id UNINDEXED,
    title,
    content,
    tokenize = 'unicode61 remove_diacritics 2'
  );
`;

function ensureSearchIndexShape(database) {
  const entry = database
    .prepare("SELECT sql FROM sqlite_master WHERE name = 'document_search'")
    .get();
  if (!entry) {
    database.exec(SEARCH_INDEX_SCHEMA);
    return;
  }
  if (/fts5/i.test(entry.sql)) return;

  // The first revision stored plain text in an ordinary table, which can neither
  // rank results nor produce a snippet. Rebuild it as an index over the same rows.
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec("ALTER TABLE document_search RENAME TO document_search_legacy");
    database.exec(SEARCH_INDEX_SCHEMA);
    database.exec(
      `INSERT INTO document_search (document_id, title, content)
       SELECT l.document_id, d.title, l.content
       FROM document_search_legacy l
       JOIN documents d ON d.id = l.document_id`,
    );
    database.exec("DROP TABLE document_search_legacy");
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

/**
 * Documents created before the index existed have no row, so a query could never
 * find them. They are indexed once at boot; every later change goes through the
 * routes that own the document. One unreadable state file must not stop the
 * server, so a document that cannot be decoded is skipped and reported.
 */
export async function ensureSearchIndex(db = getDb()) {
  const missing = db
    .prepare(
      `SELECT d.id FROM documents d
       WHERE NOT EXISTS (SELECT 1 FROM document_search WHERE document_id = d.id)`,
    )
    .all();

  for (const row of missing) {
    try {
      indexDocumentSearch(row.id, await readDocumentText(row.id), db);
    } catch (error) {
      console.error(`[search] Could not index ${row.id}: ${error.message}`);
    }
  }
}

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
  if (!userColumns.some((column) => column.name === "must_change_password")) {
    db.exec(
      "ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0",
    );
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

  ensureSearchIndexShape(db);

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
    mustChangePassword: Boolean(row.must_change_password),
    hasAvatar: hasAvatar(row.id),
    createdAt: row.created_at,
  };
}

/**
 * The workspace owner is the first account ever created; it bootstrapped the
 * workspace and is the one account that may not delete itself. Ties fall back
 * to the username order used by the member lists, so the answer is stable.
 */
export function getWorkspaceOwnerId(db = getDb()) {
  const row = db
    .prepare("SELECT id FROM users ORDER BY created_at ASC, username COLLATE NOCASE ASC LIMIT 1")
    .get();
  return row?.id ?? null;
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
 * Adds or refreshes the index row for a document. The title is read from the
 * stored row because the index has to mirror it, while the callers that save text
 * only have the text. A save that was already queued when the document was deleted
 * has no row to write, so it is dropped here rather than left as an index row for
 * a document that no longer exists.
 */
export function indexDocumentSearch(documentId, content, db = getDb()) {
  const row = db.prepare("SELECT title FROM documents WHERE id = ?").get(documentId);
  if (!row) return;
  const update = db.prepare(
    "UPDATE document_search SET title = ?, content = ? WHERE document_id = ?",
  );
  if (update.run(row.title, content, documentId).changes === 0) {
    db.prepare("INSERT INTO document_search (document_id, title, content) VALUES (?, ?, ?)").run(
      documentId,
      row.title,
      content,
    );
  }
}

/** The title is the only part of an index row a rename changes. */
export function indexDocumentTitle(documentId, title, db = getDb()) {
  db.prepare("UPDATE document_search SET title = ? WHERE document_id = ?").run(title, documentId);
}

/** An index row is removed by the code that deletes the document. */
export function removeDocumentSearch(documentId, db = getDb()) {
  db.prepare("DELETE FROM document_search WHERE document_id = ?").run(documentId);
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