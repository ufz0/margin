import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import {
  canManageDocument,
  canManageFolder,
  createAccessContext,
  normalizeDocumentVisibility,
  normalizeFolderVisibility,
} from "./access.js";
import { readAvatar } from "./avatars.js";
import {
  deleteDocumentState,
  pruneDocumentConnections,
  pruneFolderConnections,
  readLiveDocumentText,
} from "./collab.js";
import {
  getDb,
  indexDocumentSearch,
  indexDocumentTitle,
  removeDocumentSearch,
  toDocument,
  toFolder,
  toUser,
} from "./db.js";
import { HttpError } from "./errors.js";
import { notifyWorkspaceChanged } from "./events.js";
import { requireAuth } from "./auth.js";
import {
  MAX_IMAGE_BYTES,
  deleteDocumentImages,
  openDocumentImage,
  saveDocumentImage,
} from "./images.js";
import { writeTextDocumentState, readDocumentText } from "./ydoc.js";

const MAX_NAME_LENGTH = 80;
const MAX_CONTENT_LENGTH = 1_000_000;
const MAX_FOLDER_DEPTH = 64;
const MAX_SEARCH_QUERY_LENGTH = 200;
const MAX_SEARCH_RESULTS = 50;
// Access is checked after ranking, so this window bounds the work a query can do.
// A term that matches far more documents than the window can hide results the
// caller would be allowed to open, which the full scan it replaces could not.
const MAX_SEARCH_CANDIDATES = 1000;
const SEARCH_SNIPPET_TOKENS = 30;
// bm25 weights are positional and match the index columns: document_id, title, content.
const SEARCH_BM25_WEIGHTS = "0, 5.0, 1.0";
// public_share must be selected here: the share routes build their response from
// this row, and without it a publicly shared document reported "link is off".
const DOCUMENT_COLUMNS =
  "d.id, d.title, d.folder_id, d.created_by, d.created_at, d.updated_at, d.visibility, d.public_share";
const FOLDER_COLUMNS =
  "f.id, f.name, f.parent_id, f.created_by, f.visibility, f.created_at";

export const workspaceRouter = Router();

function documentRow(documentId) {
  return getDb()
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM documents d WHERE d.id = ?`)
    .get(documentId);
}

function folderRow(folderId) {
  return getDb()
    .prepare(`SELECT ${FOLDER_COLUMNS} FROM folders f WHERE f.id = ?`)
    .get(folderId);
}

function publicDocumentRow(documentId) {
  return getDb()
    .prepare(
      "SELECT id, title, created_by, public_share, updated_at FROM documents WHERE id = ?",
    )
    .get(documentId);
}

function sharePayload(row) {
  return {
    enabled: Boolean(row.public_share),
    url: `/s/doc/${row.id}`,
  };
}

function accessibleDocumentRow(documentId, user, context = createAccessContext(user)) {
  const row = documentRow(documentId);
  if (!row) return null;
  return context.canAccessDocument(row, user) ? row : null;
}

// Owners must always be able to see and revoke their own public link, even if
// folder permissions changed afterwards and the document no longer shows up for
// them. Everyone else needs ordinary access (and then fails the owner check).
function shareableDocumentRow(documentId, user) {
  const row = documentRow(documentId);
  if (!row) return null;
  if (row.created_by === user.id) return row;
  return createAccessContext(user).canAccessDocument(row, user) ? row : null;
}

function accessibleFolderRow(folderId, user, context = createAccessContext(user)) {
  const row = folderRow(folderId);
  if (!row) return null;
  return context.canAccessFolder(folderId, user) ? row : null;
}

/**
 * Builds the FTS5 match expression from the search terms. Each term is quoted as
 * a phrase, so nothing in a term is read as FTS5 syntax, and the phrase may match
 * a prefix so a partial word still matches while the user is typing. Terms with
 * nothing matchable in them are dropped, including control characters, which FTS5
 * cannot parse inside a quoted string.
 */
function searchMatchQuery(terms) {
  return terms
    .filter((term) => /[\p{L}\p{N}]/u.test(term) && !/[\p{C}]/u.test(term))
    .map((term) => `"${term.replaceAll('"', '""')}"*`)
    .join(" ");
}

/**
 * Snippets are plain text with the markers left empty, because the client
 * highlights the terms itself. A snippet for a title match stays empty, as it
 * always has: the result title is already the match.
 */
function searchSnippet(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function readDocumentVisibility(value, fallback = "inherit") {
  const visibility = normalizeDocumentVisibility(value, fallback);
  if (!visibility) {
    throw new HttpError(
      400,
      'Document access must be "inherit", "workspace" or "restricted".',
    );
  }
  return visibility;
}

function readFolderVisibility(value, fallback = "workspace") {
  const visibility = normalizeFolderVisibility(value, fallback);
  if (!visibility) {
    throw new HttpError(400, 'Folder access must be "workspace" or "restricted".');
  }
  return visibility;
}

function readUserIds(value) {
  if (!Array.isArray(value)) {
    throw new HttpError(400, "People must be a list of user ids.");
  }

  const ids = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new HttpError(400, "People must be a list of user ids.");
    }
    if (seen.has(entry)) continue;
    seen.add(entry);
    ids.push(entry);
  }

  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    const found = getDb()
      .prepare(`SELECT id FROM users WHERE id IN (${placeholders})`)
      .all(...ids);
    if (found.length !== ids.length) {
      throw new HttpError(400, "One or more selected people no longer exist.");
    }
  }

  return ids;
}

function readEligibleUserIds(value, eligibleUsers, message) {
  const ids = readUserIds(value);
  const allowed = new Set(eligibleUsers.map((row) => row.id));
  if (ids.some((id) => !allowed.has(id))) {
    throw new HttpError(400, message);
  }
  return ids;
}

function documentAccessPayload(row, user, context) {
  const userIds = context.documentGrants.get(row.id)
    ? [...context.documentGrants.get(row.id)]
    : [];
  const users = context.eligibleUsersForDocument(row).map(toUser);

  return {
    visibility:
      row.visibility === "restricted" || row.visibility === "inherit"
        ? row.visibility
        : "workspace",
    ownerId: row.created_by,
    folderId: row.folder_id ?? null,
    canManage: canManageDocument(row, user),
    userIds: userIds.filter((userId) => userId !== row.created_by),
    users,
  };
}

function folderAccessPayload(row, user, context) {
  const userIds = context.folderGrants.get(row.id)
    ? [...context.folderGrants.get(row.id)]
    : [];
  const eligible = row.parent_id
    ? context.usersWithFolderAccess(row.parent_id)
    : context.activeUsers();

  return {
    visibility: row.visibility === "restricted" ? "restricted" : "workspace",
    ownerId: row.created_by,
    parentId: row.parent_id ?? null,
    canManage: canManageFolder(row, user),
    userIds: userIds.filter((userId) => userId !== row.created_by),
    users: eligible.map(toUser),
  };
}

function documentForResponse(row, user) {
  const document = toDocument(row);
  document.canManage = canManageDocument(row, user);
  return document;
}

function readName(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `${label} is required.`);
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `${label} must be 1–${MAX_NAME_LENGTH} characters.`);
  }
  return name;
}

function readParentId(body, { optional = false } = {}) {
  if (!body || !Object.hasOwn(body, "parentId")) {
    return optional ? undefined : null;
  }
  const value = body.parentId;
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, "Parent folder must be a folder id or null.");
  }
  return value;
}

function readFolderId(body, { optional = false } = {}) {
  if (!body || !Object.hasOwn(body, "folderId")) {
    return optional ? undefined : null;
  }
  const value = body.folderId;
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, "Folder must be a folder id or null.");
  }
  return value;
}

function assertFolderExists(folderId, message) {
  if (folderId === null) return;
  const found = getDb().prepare("SELECT id FROM folders WHERE id = ?").get(folderId);
  if (!found) throw new HttpError(400, message);
}

function wouldCreateCycle(folderId, parentId) {
  if (parentId === null) return false;

  const hit = getDb()
    .prepare(
      `WITH RECURSIVE ancestors(id) AS (
         SELECT id FROM folders WHERE id = ?
         UNION
         SELECT f.parent_id
         FROM folders f
         JOIN ancestors a ON f.id = a.id
         WHERE f.parent_id IS NOT NULL
       )
       SELECT 1 AS hit FROM ancestors WHERE id = ? LIMIT 1`,
    )
    .get(parentId, folderId);

  return Boolean(hit);
}

function folderTreeIndex() {
  const rows = getDb().prepare(`SELECT ${FOLDER_COLUMNS} FROM folders f`).all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map();
  for (const row of rows) {
    if (!row.parent_id) continue;
    const list = children.get(row.parent_id) ?? [];
    list.push(row);
    children.set(row.parent_id, list);
  }
  return { byId, children };
}

function folderDepth(folderId, byId) {
  let depth = 0;
  const seen = new Set();
  let cursor = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const row = byId.get(cursor);
    if (!row || !row.parent_id) break;
    cursor = row.parent_id;
    depth += 1;
  }
  return depth;
}

function subtreeHeight(folderId, children) {
  let height = 0;
  const seen = new Set();
  const stack = [{ id: folderId, depth: 0 }];
  while (stack.length > 0) {
    const { id, depth } = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    if (depth > height) height = depth;
    for (const child of children.get(id) ?? []) {
      stack.push({ id: child.id, depth: depth + 1 });
    }
  }
  return height;
}

function assertFolderDepth(parentId, movedFolderId = null) {
  const index = folderTreeIndex();
  const baseDepth = parentId ? folderDepth(parentId, index.byId) + 1 : 0;
  const height = movedFolderId ? subtreeHeight(movedFolderId, index.children) : 0;
  if (baseDepth + height > MAX_FOLDER_DEPTH) {
    throw new HttpError(
      400,
      `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`,
    );
  }
}

function collectFolderSubtree(folderId) {
  const index = folderTreeIndex();
  const result = [];
  const seen = new Set();
  const stack = [{ id: folderId, depth: 0 }];
  while (stack.length > 0) {
    const { id, depth } = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const row = index.byId.get(id);
    if (!row) continue;
    result.push({ row, depth });
    for (const child of index.children.get(id) ?? []) {
      stack.push({ id: child.id, depth: depth + 1 });
    }
  }
  return result;
}

function folderSubtreeDocuments(subtree) {
  const db = getDb();
  const statement = db.prepare(
    "SELECT id, folder_id, created_by FROM documents WHERE folder_id = ?",
  );
  const documents = [];
  for (const { row } of subtree) documents.push(...statement.all(row.id));
  return documents;
}

function folderHasForeignDocuments(folderId, userId) {
  const db = getDb();
  const statement = db.prepare(
    "SELECT 1 AS hit FROM documents WHERE folder_id = ? AND created_by <> ? LIMIT 1",
  );
  return collectFolderSubtree(folderId).some(({ row }) =>
    Boolean(statement.get(row.id, userId)),
  );
}

function documentAudience(row, context) {
  const ids = new Set();
  for (const actor of context.activeUsers()) {
    if (context.canAccessDocument(row, actor)) ids.add(actor.id);
  }
  return ids;
}

function folderAudience(folderId, context) {
  const ids = new Set();
  for (const actor of context.activeUsers()) {
    if (context.canAccessFolder(folderId, actor)) ids.add(actor.id);
  }
  return ids;
}

function unionAudiences(...audiences) {
  const ids = new Set();
  for (const audience of audiences) {
    for (const id of audience) ids.add(id);
  }
  return ids;
}

function newDocumentDraft(body) {
  const value = body?.title;
  let title = "Untitled document";
  let content = "";

  if (value !== undefined && value !== null) {
    if (typeof value !== "string") {
      throw new HttpError(400, "Document title must be text.");
    }

    const trimmed = value.trim();
    if (trimmed.length > MAX_NAME_LENGTH) {
      throw new HttpError(
        400,
        `Document title must be 1–${MAX_NAME_LENGTH} characters.`,
      );
    }
    if (trimmed.length > 0) {
      title = trimmed;
      content = `# ${trimmed}\n\n`;
    }
  }

  // Imported Markdown arrives verbatim; freshly created documents start with a heading.
  if (body && Object.hasOwn(body, "content")) {
    if (typeof body.content !== "string") {
      throw new HttpError(400, "Document content must be text.");
    }
    if (body.content.length > MAX_CONTENT_LENGTH) {
      throw new HttpError(
        400,
        `Document content must be at most ${MAX_CONTENT_LENGTH.toLocaleString("en-US")} characters.`,
      );
    }
    content = body.content;
  }

  return { title, content };
}

async function cleanupDocumentStates(documentIds) {
  await Promise.all(
    documentIds.map((documentId) =>
      deleteDocumentState(documentId).catch((error) => {
        console.error(
          `[workspace] Could not clean up document ${documentId}: ${error.message}`,
        );
      }),
    ),
  );
}

workspaceRouter.get("/tree", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const activeUsers = context.activeUsers();
  // True when the caller is the only active member who can reach the item.
  // Other accounts' administrator access is ignored: the lock marks something
  // the owner has not shared with another person, not what an admin could open.
  const hasSoleAccess = (ownerId, canAccess) => {
    let onlyUserId = null;
    for (const actor of activeUsers) {
      if (actor.is_admin && actor.id !== ownerId) continue;
      if (!canAccess(actor)) continue;
      if (onlyUserId !== null) return false;
      onlyUserId = actor.id;
    }
    return onlyUserId === req.user.id;
  };
  const folders = db
    .prepare(
      `SELECT id, name, parent_id, created_by, visibility, created_at
       FROM folders
       ORDER BY name COLLATE NOCASE ASC, created_at ASC`,
    )
    .all()
    .filter((row) => context.canAccessFolder(row.id, req.user))
    .map((row) => {
      const folder = toFolder(row);
      folder.canManage = canManageFolder(row, req.user);
      folder.soleAccess = hasSoleAccess(row.created_by, (actor) =>
        context.canAccessFolder(row.id, actor),
      );
      return folder;
    });
  const documents = db
    .prepare(
      `SELECT ${DOCUMENT_COLUMNS}
       FROM documents d
       ORDER BY d.updated_at DESC, d.created_at DESC`,
    )
    .all()
    .filter((row) => context.canAccessDocument(row, req.user))
    .map((row) => {
      const document = toDocument(row);
      document.canManage = canManageDocument(row, req.user);
      document.soleAccess = hasSoleAccess(row.created_by, (actor) =>
        context.canAccessDocument(row, actor),
      );
      return document;
    });

  // Pins belong to one account, so only this user's come back, most recent
  // first, narrowed to the documents the caller can actually open.
  const accessibleIds = new Set(documents.map((document) => String(document.id)));
  const pinnedIds = db
    .prepare(
      `SELECT document_id FROM user_document_pins
       WHERE user_id = ? ORDER BY pinned_at DESC`,
    )
    .all(req.user.id)
    .map((row) => String(row.document_id))
    .filter((id) => accessibleIds.has(id));

  const accessibleFolderIds = new Set(folders.map((folder) => String(folder.id)));
  const pinnedFolderIds = db
    .prepare(
      `SELECT folder_id FROM user_folder_pins
       WHERE user_id = ? ORDER BY pinned_at DESC`,
    )
    .all(req.user.id)
    .map((row) => String(row.folder_id))
    .filter((id) => accessibleFolderIds.has(id));

  res.json({ folders, documents, pinnedIds, pinnedFolderIds });
});

// Pinning is a personal bookmark: it rearranges only this account's sidebar, so
// it needs access to the document rather than the right to change it.
workspaceRouter.post("/documents/:id/pin", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  if (!accessibleDocumentRow(req.params.id, req.user, context)) {
    throw new HttpError(404, "Document not found.");
  }
  // Re-pinning moves the document back to the top of the Pinned list.
  db.prepare(
    `INSERT INTO user_document_pins (user_id, document_id, pinned_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, document_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
  ).run(req.user.id, req.params.id, Date.now());
  res.status(204).end();
});

workspaceRouter.delete("/documents/:id/pin", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  if (!accessibleDocumentRow(req.params.id, req.user, context)) {
    throw new HttpError(404, "Document not found.");
  }
  db.prepare("DELETE FROM user_document_pins WHERE user_id = ? AND document_id = ?").run(
    req.user.id,
    req.params.id,
  );
  res.status(204).end();
});

workspaceRouter.post("/folders/:id/pin", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const existing = folderRow(req.params.id);
  if (!existing || !context.canAccessFolder(existing.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  db.prepare(
    `INSERT INTO user_folder_pins (user_id, folder_id, pinned_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, folder_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
  ).run(req.user.id, existing.id, Date.now());
  res.status(204).end();
});

workspaceRouter.delete("/folders/:id/pin", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const existing = folderRow(req.params.id);
  if (!existing || !context.canAccessFolder(existing.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  db.prepare("DELETE FROM user_folder_pins WHERE user_id = ? AND folder_id = ?").run(
    req.user.id,
    existing.id,
  );
  res.status(204).end();
});

// Workspace-wide search, answered from the FTS5 index: the match finds candidate
// documents, SQLite ranks them, and the snippet comes from the indexed text.
// Access is checked on the way out with the same rules as the tree, so a query
// never shows a document the caller cannot open.
workspaceRouter.get("/search", requireAuth, (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!query) throw new HttpError(400, "Enter a search term.");
  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    throw new HttpError(
      400,
      `Search must be at most ${MAX_SEARCH_QUERY_LENGTH} characters.`,
    );
  }

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matchQuery = searchMatchQuery(terms);
  if (!matchQuery) {
    // An empty FTS5 expression matches every document, so a query with nothing
    // matchable in it has to answer with nothing instead.
    res.json({ query, results: [] });
    return;
  }

  const context = createAccessContext(req.user);
  const rows = getDb()
    .prepare(
      `SELECT ${DOCUMENT_COLUMNS},
              bm25(document_search, ${SEARCH_BM25_WEIGHTS}) AS score,
              snippet(document_search, 2, '', '', '…', ${SEARCH_SNIPPET_TOKENS}) AS snippet
       FROM document_search
       JOIN documents d ON d.id = document_search.document_id
       WHERE document_search MATCH ?
       ORDER BY score, d.updated_at DESC, d.created_at DESC
       LIMIT ?`,
    )
    .all(matchQuery, MAX_SEARCH_CANDIDATES);

  const results = [];
  for (const row of rows) {
    if (!context.canAccessDocument(row, req.user)) continue;

    const document = toDocument(row);
    const titleLower = String(row.title ?? "").toLowerCase();
    document.matchType = terms.every((term) => titleLower.includes(term)) ? "title" : "content";
    document.snippet = document.matchType === "title" ? "" : searchSnippet(row.snippet);
    results.push(document);
    if (results.length >= MAX_SEARCH_RESULTS) break;
  }

  // Grouping only, so the relevance order the index produced is kept inside each
  // group; sorting is stable, and recency is the tie-break in the query itself.
  results.sort((a, b) => {
    if (a.matchType === b.matchType) return 0;
    return a.matchType === "title" ? -1 : 1;
  });

  res.json({ query, results });
});

// Public shares are read-only and only exist while the owner keeps the flag on.
workspaceRouter.get("/public/documents/:id", async (req, res) => {
  const row = publicDocumentRow(req.params.id);
  if (!row || !row.public_share) {
    throw new HttpError(404, "Document not found.");
  }

  const content =
    (await readLiveDocumentText(row.id).catch(() => null)) ??
    (await readDocumentText(row.id));
  res.json({
    document: {
      id: row.id,
      title: row.title,
      updatedAt: row.updated_at,
    },
    content,
  });
});

workspaceRouter.post("/folders", requireAuth, (req, res) => {
  const name = readName(req.body?.name, "Folder name");
  const parentId = readParentId(req.body);
  const visibility = readFolderVisibility(req.body?.visibility);
  const context = createAccessContext(req.user);
  assertFolderExists(parentId, "Parent folder not found.");
  if (parentId !== null && !context.canAccessFolder(parentId, req.user)) {
    throw new HttpError(404, "Parent folder not found.");
  }
  assertFolderDepth(parentId);

  const eligible = parentId
    ? context.usersWithFolderAccess(parentId)
    : context.activeUsers();
  const userIds =
    req.body && Object.hasOwn(req.body, "userIds")
      ? readEligibleUserIds(
          req.body.userIds,
          eligible,
          "Only people with access to the parent folder can be selected.",
        ).filter((userId) => userId !== req.user.id)
      : [];

  const folder = {
    id: randomUUID(),
    name,
    parentId,
    createdBy: req.user.id,
    createdAt: Date.now(),
    visibility,
    canManage: true,
  };

  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO folders
         (id, name, parent_id, created_by, visibility, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      folder.id,
      folder.name,
      folder.parentId,
      folder.createdBy,
      folder.visibility,
      folder.createdAt,
    );
    const grant = db.prepare(
      "INSERT INTO folder_access (folder_id, user_id) VALUES (?, ?)",
    );
    for (const userId of userIds) grant.run(folder.id, userId);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  notifyWorkspaceChanged(
    { reason: "folder-created", folderId: folder.id },
    folderAudience(folder.id, createAccessContext(req.user)),
  );
  res.status(201).json({ folder });
});

workspaceRouter.patch("/folders/:id", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const existing = folderRow(req.params.id);
  if (!existing || !context.canAccessFolder(existing.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  if (!canManageFolder(existing, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can change this folder.");
  }

  let name = existing.name;
  let parentId = existing.parent_id ?? null;
  let changed = false;

  if (req.body && Object.hasOwn(req.body, "name")) {
    name = readName(req.body.name, "Folder name");
    changed = true;
  }

  if (req.body && Object.hasOwn(req.body, "parentId")) {
    const nextParentId = readParentId(req.body, { optional: true });
    assertFolderExists(nextParentId, "Parent folder not found.");
    if (nextParentId !== null && !context.canAccessFolder(nextParentId, req.user)) {
      throw new HttpError(404, "Parent folder not found.");
    }
    if (wouldCreateCycle(existing.id, nextParentId)) {
      throw new HttpError(
        400,
        "A folder cannot be moved inside itself or one of its subfolders.",
      );
    }
    if (nextParentId !== (existing.parent_id ?? null)) {
      if (!req.user.isAdmin && folderHasForeignDocuments(existing.id, req.user.id)) {
        throw new HttpError(
          403,
          "This folder contains documents owned by other people. Only an administrator can move it.",
        );
      }
      assertFolderDepth(nextParentId, existing.id);
    }
    parentId = nextParentId;
    changed = true;
  }

  const previousAudience = folderAudience(existing.id, context);

  if (changed) {
    db.prepare("UPDATE folders SET name = ?, parent_id = ? WHERE id = ?").run(
      name,
      parentId,
      existing.id,
    );
    if (parentId !== (existing.parent_id ?? null)) pruneFolderConnections(existing.id);
  }

  const fresh = folderRow(existing.id);
  const folder = toFolder(fresh);
  folder.canManage = canManageFolder(fresh, req.user);
  notifyWorkspaceChanged(
    { reason: "folder-updated", folderId: folder.id },
    unionAudiences(previousAudience, folderAudience(folder.id, createAccessContext(req.user))),
  );
  res.json({ folder });
});

workspaceRouter.delete("/folders/:id", requireAuth, async (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const existing = folderRow(req.params.id);
  if (!existing || !context.canAccessFolder(existing.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  if (!canManageFolder(existing, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can delete this folder.");
  }

  const subtree = collectFolderSubtree(existing.id);
  const documents = folderSubtreeDocuments(subtree);
  const audience = folderAudience(existing.id, context);

  const protectedFolder = subtree.some(
    ({ row }) => !canManageFolder(row, req.user),
  );
  if (protectedFolder) {
    throw new HttpError(
      403,
      "This folder contains folders that only their owner or an administrator can delete.",
    );
  }

  const protectedDocument = documents.some(
    (row) => !canManageDocument({ created_by: row.created_by }, req.user),
  );
  if (protectedDocument) {
    throw new HttpError(
      403,
      "This folder contains documents that only their owner or an administrator can delete.",
    );
  }

  // Delete documents and then folders from the deepest level up. This avoids
  // SQLite's recursive-trigger depth limit on very old, deeply nested trees.
  db.exec("BEGIN IMMEDIATE");
  try {
    const deleteDocument = db.prepare("DELETE FROM documents WHERE id = ?");
    const deleteSearchRow = db.prepare("DELETE FROM document_search WHERE document_id = ?");
    for (const document of documents) {
      deleteDocument.run(document.id);
      deleteSearchRow.run(document.id);
    }
    const deleteFolder = db.prepare("DELETE FROM folders WHERE id = ?");
    const deepestFirst = [...subtree].sort((a, b) => b.depth - a.depth);
    for (const { row } of deepestFirst) deleteFolder.run(row.id);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  notifyWorkspaceChanged(
    {
      reason: "folder-deleted",
      folderId: existing.id,
      documentIds: documents.map((row) => row.id),
    },
    audience,
  );
  await Promise.all(documents.map((row) => deleteDocumentImages(row.id)));
  await cleanupDocumentStates(documents.map((row) => row.id));

  res.status(204).end();
});

workspaceRouter.get("/folders/:id/access", requireAuth, (req, res) => {
  const context = createAccessContext(req.user);
  const row = folderRow(req.params.id);
  if (!row || !context.canAccessFolder(row.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  res.json({ access: folderAccessPayload(row, req.user, context) });
});

workspaceRouter.patch("/folders/:id/access", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const row = folderRow(req.params.id);
  if (!row || !context.canAccessFolder(row.id, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }
  if (!canManageFolder(row, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can change folder access.");
  }

  const visibility = readFolderVisibility(
    req.body?.visibility,
    row.visibility ?? "workspace",
  );
  const userIds = Object.hasOwn(req.body ?? {}, "userIds")
    ? readEligibleUserIds(
        req.body.userIds,
        row.parent_id
          ? context.usersWithFolderAccess(row.parent_id)
          : context.activeUsers(),
        "Only people with access to the parent folder can be selected.",
      ).filter((userId) => userId !== row.created_by)
    : null;

  const currentGrants = context.folderGrants.get(row.id) ?? new Set();
  const nextGrants = userIds === null ? null : new Set(userIds);
  const accessChanged =
    visibility !== (row.visibility ?? "workspace") ||
    (nextGrants !== null &&
      (nextGrants.size !== currentGrants.size ||
        [...nextGrants].some((userId) => !currentGrants.has(userId))));

  if (
    accessChanged &&
    !req.user.isAdmin &&
    folderHasForeignDocuments(row.id, req.user.id)
  ) {
    throw new HttpError(
      403,
      "This folder contains documents owned by other people. Only an administrator can change its access.",
    );
  }

  const previousAudience = folderAudience(row.id, context);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE folders SET visibility = ? WHERE id = ?").run(
      visibility,
      row.id,
    );
    if (userIds !== null) {
      db.prepare("DELETE FROM folder_access WHERE folder_id = ?").run(row.id);
      const insert = db.prepare(
        "INSERT INTO folder_access (folder_id, user_id) VALUES (?, ?)",
      );
      for (const userId of userIds) insert.run(row.id, userId);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  pruneFolderConnections(row.id);
  const freshContext = createAccessContext(req.user);
  notifyWorkspaceChanged(
    { reason: "folder-access", folderId: row.id },
    unionAudiences(previousAudience, folderAudience(row.id, freshContext)),
  );

  const fresh = folderRow(row.id);
  res.json({ access: folderAccessPayload(fresh, req.user, freshContext) });
});

workspaceRouter.post("/documents", requireAuth, async (req, res) => {
  const { title, content } = newDocumentDraft(req.body);
  const folderId = readFolderId(req.body);
  const visibility = readDocumentVisibility(req.body?.visibility);
  const context = createAccessContext(req.user);
  assertFolderExists(folderId, "Folder not found.");
  if (folderId !== null && !context.canAccessFolder(folderId, req.user)) {
    throw new HttpError(404, "Folder not found.");
  }

  const eligible = folderId
    ? context.usersWithFolderAccess(folderId)
    : context.activeUsers();
  const userIds =
    req.body && Object.hasOwn(req.body, "userIds")
      ? readEligibleUserIds(
          req.body.userIds,
          eligible,
          "Only people with access to the folder can be selected.",
        ).filter((userId) => userId !== req.user.id)
      : [];

  const now = Date.now();
  const document = {
    id: randomUUID(),
    title,
    folderId,
    createdBy: req.user.id,
    createdAt: now,
    updatedAt: now,
    visibility,
    canManage: true,
  };

  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO documents
         (id, title, folder_id, created_by, visibility, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      document.id,
      document.title,
      document.folderId,
      document.createdBy,
      document.visibility,
      document.createdAt,
      document.updatedAt,
    );

    const grant = db.prepare(
      "INSERT INTO document_access (document_id, user_id) VALUES (?, ?)",
    );
    for (const userId of userIds) grant.run(document.id, userId);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  try {
    await writeTextDocumentState(document.id, content);
  } catch (error) {
    db.prepare("DELETE FROM documents WHERE id = ?").run(document.id);
    throw error;
  }

  indexDocumentSearch(document.id, content);

  notifyWorkspaceChanged(
    { reason: "document-created", documentId: document.id },
    documentAudience(documentRow(document.id), createAccessContext(req.user)),
  );
  res.status(201).json({ document });
});

workspaceRouter.get("/documents/:id", requireAuth, (req, res) => {
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ document: documentForResponse(row, req.user) });
});

workspaceRouter.get("/documents/:id/share", requireAuth, (req, res) => {
  const row = shareableDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  if (row.created_by !== req.user.id) {
    throw new HttpError(403, "Only the owner can share this document.");
  }
  res.json({ share: sharePayload(row) });
});

workspaceRouter.patch("/documents/:id/share", requireAuth, (req, res) => {
  const row = shareableDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  if (row.created_by !== req.user.id) {
    throw new HttpError(403, "Only the owner can share this document.");
  }
  if (typeof req.body?.enabled !== "boolean") {
    throw new HttpError(400, "Share enabled must be true or false.");
  }

  getDb()
    .prepare("UPDATE documents SET public_share = ? WHERE id = ?")
    .run(req.body.enabled ? 1 : 0, row.id);

  res.json({
    share: sharePayload({ ...row, public_share: req.body.enabled ? 1 : 0 }),
  });
});

workspaceRouter.post(
  "/documents/:id/images",
  requireAuth,
  express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }),
  async (req, res) => {
    const row = accessibleDocumentRow(req.params.id, req.user);
    if (!row) throw new HttpError(404, "Document not found.");

    const filename = req.headers["x-file-name"];
    const image = await saveDocumentImage(
      row.id,
      req.body,
      typeof filename === "string" ? filename : "",
      req.user.id,
    );
    res.status(201).json({ image });
  },
);

workspaceRouter.get("/documents/:id/images/:filename", async (req, res) => {
  const row = req.user ? accessibleDocumentRow(req.params.id, req.user) : null;
  const sharedRow = row ? null : publicDocumentRow(req.params.id);
  if (!row && !sharedRow?.public_share) {
    throw new HttpError(404, "Document not found.");
  }

  const image = await openDocumentImage(
    row?.id ?? sharedRow.id,
    req.params.filename,
  );
  if (!image) throw new HttpError(404, "Image not found.");

  res.type(image.content_type);
  res.setHeader(
    "Cache-Control",
    row ? "private, max-age=3600" : "no-store",
  );
  res.sendFile(image.filePath, { dotfiles: "allow" });
});

workspaceRouter.get("/documents/:id/access", requireAuth, (req, res) => {
  const context = createAccessContext(req.user);
  const row = accessibleDocumentRow(req.params.id, req.user, context);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ access: documentAccessPayload(row, req.user, context) });
});

workspaceRouter.patch("/documents/:id/access", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const row = accessibleDocumentRow(req.params.id, req.user, context);
  if (!row) throw new HttpError(404, "Document not found.");
  if (!canManageDocument(row, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can change access.");
  }

  const visibility = readDocumentVisibility(
    req.body?.visibility,
    row.visibility ?? "inherit",
  );
  const userIds = Object.hasOwn(req.body ?? {}, "userIds")
    ? readEligibleUserIds(
        req.body.userIds,
        context.eligibleUsersForDocument(row),
        "Only people with access to the folder can be selected.",
      )
    : null;

  const previousAudience = documentAudience(row, context);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE documents SET visibility = ?, updated_at = ? WHERE id = ?").run(
      visibility,
      Date.now(),
      row.id,
    );

    if (userIds !== null) {
      const grants = userIds.filter((userId) => userId !== row.created_by);
      db.prepare("DELETE FROM document_access WHERE document_id = ?").run(row.id);
      const insert = db.prepare(
        "INSERT INTO document_access (document_id, user_id) VALUES (?, ?)",
      );
      for (const userId of grants) insert.run(row.id, userId);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  pruneDocumentConnections(row.id);
  const fresh = documentRow(row.id);
  const freshContext = createAccessContext(req.user);
  notifyWorkspaceChanged(
    { reason: "document-access", documentId: row.id },
    unionAudiences(previousAudience, documentAudience(fresh, freshContext)),
  );

  res.json({ access: documentAccessPayload(fresh, req.user, freshContext) });
});

workspaceRouter.patch("/documents/:id", requireAuth, (req, res) => {
  const db = getDb();
  const context = createAccessContext(req.user);
  const existing = accessibleDocumentRow(req.params.id, req.user, context);
  if (!existing) throw new HttpError(404, "Document not found.");

  let title = existing.title;
  let folderId = existing.folder_id ?? null;
  let changed = false;

  if (req.body && Object.hasOwn(req.body, "title")) {
    title = readName(req.body.title, "Document title");
    changed = true;
  }

  if (req.body && Object.hasOwn(req.body, "folderId")) {
    folderId = readFolderId(req.body, { optional: true });
    assertFolderExists(folderId, "Folder not found.");
    if (folderId !== null && !context.canAccessFolder(folderId, req.user)) {
      throw new HttpError(404, "Folder not found.");
    }
    if (folderId !== (existing.folder_id ?? null) && existing.created_by !== req.user.id) {
      throw new HttpError(403, "Only the owner can move this document.");
    }
    changed = true;
  }

  const previousAudience = documentAudience(existing, context);

  if (changed) {
    db.prepare("UPDATE documents SET title = ?, folder_id = ?, updated_at = ? WHERE id = ?")
      .run(title, folderId, Date.now(), existing.id);
    if (title !== existing.title) indexDocumentTitle(existing.id, title, db);
    if (folderId !== (existing.folder_id ?? null)) {
      pruneDocumentConnections(existing.id);
    }
    const fresh = documentRow(existing.id);
    const freshContext = createAccessContext(req.user);
    notifyWorkspaceChanged(
      { reason: "document-updated", documentId: existing.id },
      unionAudiences(previousAudience, documentAudience(fresh, freshContext)),
    );
  }

  const document = documentForResponse(documentRow(existing.id), req.user);
  res.json({ document });
});

workspaceRouter.delete("/documents/:id", requireAuth, async (req, res) => {
  const db = getDb();
  const existing = accessibleDocumentRow(req.params.id, req.user);
  if (!existing) throw new HttpError(404, "Document not found.");
  if (!canManageDocument(existing, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can delete this document.");
  }

  const audience = documentAudience(existing, createAccessContext(req.user));
  db.prepare("DELETE FROM documents WHERE id = ?").run(existing.id);
  removeDocumentSearch(existing.id, db);
  notifyWorkspaceChanged(
    { reason: "document-deleted", documentId: existing.id },
    audience,
  );
  await deleteDocumentImages(existing.id);
  await cleanupDocumentStates([existing.id]);

  res.status(204).end();
});

workspaceRouter.get("/users", requireAuth, (_req, res) => {
  const users = getDb()
    .prepare(
      `SELECT id, username, color, is_admin, is_disabled, must_change_password, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);

  res.json({ users });
});

// Profile pictures are visible to every signed-in member, the same audience
// as the member list above. The /api no-store header keeps uploads visible
// immediately because the URL is stable.
workspaceRouter.get("/users/:id/avatar", requireAuth, async (req, res) => {
  const avatar = await readAvatar(req.params.id);
  if (!avatar) throw new HttpError(404, "No profile picture.");
  res.type(avatar.contentType);
  res.sendFile(avatar.filePath);
});
