import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import {
  canAccessDocument,
  canManageDocument,
  normalizeVisibility,
} from "./access.js";
import { deleteDocumentState, pruneDocumentConnections } from "./collab.js";
import { getDb, toDocument, toFolder, toUser } from "./db.js";
import { HttpError } from "./errors.js";
import { requireAuth } from "./auth.js";
import {
  MAX_IMAGE_BYTES,
  deleteDocumentImages,
  openDocumentImage,
  saveDocumentImage,
} from "./images.js";
import { writeTextDocumentState } from "./ydoc.js";

const MAX_NAME_LENGTH = 80;
const DOCUMENT_COLUMNS =
  "d.id, d.title, d.folder_id, d.created_by, d.created_at, d.updated_at, d.visibility";

export const workspaceRouter = Router();

function documentRow(documentId, user) {
  return getDb()
    .prepare(
      `SELECT ${DOCUMENT_COLUMNS},
              CASE WHEN d.created_by = ? OR ? = 1 THEN 1 ELSE 0 END AS can_manage
       FROM documents d
       WHERE d.id = ?`,
    )
    .get(user.id, user.isAdmin ? 1 : 0, documentId);
}

function accessibleDocumentRow(documentId, user) {
  const row = documentRow(documentId, user);
  if (!row) return null;
  return canAccessDocument(row, user) ? row : null;
}

function readVisibility(value, fallback = "workspace") {
  const visibility = normalizeVisibility(value, fallback);
  if (!visibility) {
    throw new HttpError(400, 'Access must be either "workspace" or "restricted".');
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

function accessPayload(row, user) {
  const db = getDb();
  const userIds = db
    .prepare("SELECT user_id FROM document_access WHERE document_id = ?")
    .all(row.id)
    .map((grant) => grant.user_id)
    .filter((userId) => userId !== row.created_by);
  const users = db
    .prepare(
      `SELECT id, username, color, is_admin, is_disabled, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);

  return {
    visibility: row.visibility === "restricted" ? "restricted" : "workspace",
    ownerId: row.created_by,
    canManage: canManageDocument(row, user),
    userIds,
    users,
  };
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

function newDocumentTitle(value) {
  if (value === undefined || value === null) {
    return { title: "Untitled document", content: "" };
  }
  if (typeof value !== "string") {
    throw new HttpError(400, "Document title must be text.");
  }

  const title = value.trim();
  if (title.length > MAX_NAME_LENGTH) {
    throw new HttpError(
      400,
      `Document title must be 1–${MAX_NAME_LENGTH} characters.`,
    );
  }
  if (title.length === 0) {
    return { title: "Untitled document", content: "" };
  }
  return { title, content: `# ${title}\n\n` };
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
  const userId = req.user.id;
  const admin = req.user.isAdmin ? 1 : 0;
  const folders = db
    .prepare(
      `SELECT id, name, parent_id, created_by, created_at
       FROM folders
       ORDER BY name COLLATE NOCASE ASC, created_at ASC`,
    )
    .all()
    .map(toFolder);
  const documents = db
    .prepare(
      `SELECT ${DOCUMENT_COLUMNS},
              CASE WHEN d.created_by = ? OR ? = 1 THEN 1 ELSE 0 END AS can_manage
       FROM documents d
       WHERE d.created_by = ?
          OR ? = 1
          OR d.visibility = 'workspace'
          OR EXISTS (
               SELECT 1 FROM document_access da
               WHERE da.document_id = d.id AND da.user_id = ?
             )
       ORDER BY d.updated_at DESC, d.created_at DESC`,
    )
    .all(userId, admin, userId, admin, userId)
    .map(toDocument);

  res.json({ folders, documents });
});

workspaceRouter.post("/folders", requireAuth, (req, res) => {
  const name = readName(req.body?.name, "Folder name");
  const parentId = readParentId(req.body);
  assertFolderExists(parentId, "Parent folder not found.");

  const folder = {
    id: randomUUID(),
    name,
    parentId,
    createdBy: req.user.id,
    createdAt: Date.now(),
  };

  getDb()
    .prepare(
      "INSERT INTO folders (id, name, parent_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      folder.id,
      folder.name,
      folder.parentId,
      folder.createdBy,
      folder.createdAt,
    );

  res.status(201).json({ folder });
});

workspaceRouter.patch("/folders/:id", requireAuth, (req, res) => {
  const db = getDb();
  const existing = db
    .prepare("SELECT id, name, parent_id, created_by, created_at FROM folders WHERE id = ?")
    .get(req.params.id);
  if (!existing) throw new HttpError(404, "Folder not found.");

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
    if (wouldCreateCycle(existing.id, nextParentId)) {
      throw new HttpError(
        400,
        "A folder cannot be moved inside itself or one of its subfolders.",
      );
    }
    parentId = nextParentId;
    changed = true;
  }

  if (changed) {
    db.prepare("UPDATE folders SET name = ?, parent_id = ? WHERE id = ?").run(
      name,
      parentId,
      existing.id,
    );
  }

  const folder = db
    .prepare("SELECT id, name, parent_id, created_by, created_at FROM folders WHERE id = ?")
    .get(existing.id);

  res.json({ folder: toFolder(folder) });
});

workspaceRouter.delete("/folders/:id", requireAuth, async (req, res) => {
  const db = getDb();
  const existing = db.prepare("SELECT id FROM folders WHERE id = ?").get(req.params.id);
  if (!existing) throw new HttpError(404, "Folder not found.");

  const documents = db
    .prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT id FROM folders WHERE id = ?
         UNION ALL
         SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
       )
       SELECT d.id, d.created_by FROM documents d JOIN subtree s ON d.folder_id = s.id`,
    )
    .all(existing.id);

  const protectedDocument = documents.some(
    (row) => !canManageDocument({ created_by: row.created_by }, req.user),
  );
  if (protectedDocument) {
    throw new HttpError(
      403,
      "This folder contains documents that only their owner or an administrator can delete.",
    );
  }

  // Foreign keys cascade through subfolders and their documents.
  db.prepare("DELETE FROM folders WHERE id = ?").run(existing.id);
  await Promise.all(documents.map((row) => deleteDocumentImages(row.id)));
  await cleanupDocumentStates(documents.map((row) => row.id));

  res.status(204).end();
});

workspaceRouter.post("/documents", requireAuth, async (req, res) => {
  const { title, content } = newDocumentTitle(req.body?.title);
  const folderId = readFolderId(req.body);
  const visibility = readVisibility(req.body?.visibility);
  const userIds =
    req.body && Object.hasOwn(req.body, "userIds")
      ? readUserIds(req.body.userIds).filter((userId) => userId !== req.user.id)
      : [];
  assertFolderExists(folderId, "Folder not found.");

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

  res.status(201).json({ document });
});

workspaceRouter.get("/documents/:id", requireAuth, (req, res) => {
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ document: toDocument(row) });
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
    );
    res.status(201).json({ image });
  },
);

workspaceRouter.get("/documents/:id/images/:filename", requireAuth, async (req, res) => {
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");

  const image = await openDocumentImage(row.id, req.params.filename);
  if (!image) throw new HttpError(404, "Image not found.");

  res.type(image.content_type);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(image.filePath, { dotfiles: "allow" });
});

workspaceRouter.get("/documents/:id/access", requireAuth, (req, res) => {
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ access: accessPayload(row, req.user) });
});

workspaceRouter.patch("/documents/:id/access", requireAuth, (req, res) => {
  const db = getDb();
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  if (!canManageDocument(row, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can change access.");
  }

  const visibility = readVisibility(req.body?.visibility, row.visibility ?? "workspace");
  const userIds = Object.hasOwn(req.body ?? {}, "userIds")
    ? readUserIds(req.body.userIds)
    : null;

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

  const fresh = documentRow(row.id, req.user);
  res.json({ access: accessPayload(fresh, req.user) });
});

workspaceRouter.patch("/documents/:id", requireAuth, (req, res) => {
  const db = getDb();
  const existing = accessibleDocumentRow(req.params.id, req.user);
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
    changed = true;
  }

  if (changed) {
    db.prepare("UPDATE documents SET title = ?, folder_id = ?, updated_at = ? WHERE id = ?")
      .run(title, folderId, Date.now(), existing.id);
  }

  const document = documentRow(existing.id, req.user);
  res.json({ document: toDocument(document) });
});

workspaceRouter.delete("/documents/:id", requireAuth, async (req, res) => {
  const db = getDb();
  const existing = accessibleDocumentRow(req.params.id, req.user);
  if (!existing) throw new HttpError(404, "Document not found.");
  if (!canManageDocument(existing, req.user)) {
    throw new HttpError(403, "Only the owner or an administrator can delete this document.");
  }

  db.prepare("DELETE FROM documents WHERE id = ?").run(existing.id);
  await deleteDocumentImages(existing.id);
  await cleanupDocumentStates([existing.id]);

  res.status(204).end();
});

workspaceRouter.get("/users", requireAuth, (_req, res) => {
  const users = getDb()
    .prepare(
      `SELECT id, username, color, is_admin, is_disabled, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);

  res.json({ users });
});
