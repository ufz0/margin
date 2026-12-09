import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import {
  canManageDocument,
  canManageFolder,
  createAccessContext,
  normalizeDocumentVisibility,
  normalizeFolderVisibility,
} from "./access.js";
import {
  deleteDocumentState,
  pruneDocumentConnections,
  pruneFolderConnections,
} from "./collab.js";
import { getDb, toDocument, toFolder, toUser } from "./db.js";
import { HttpError } from "./errors.js";
import { notifyWorkspaceChanged } from "./events.js";
import { requireAuth } from "./auth.js";
import {
  MAX_IMAGE_BYTES,
  deleteDocumentImages,
  openDocumentImage,
  saveDocumentImage,
} from "./images.js";
import { writeTextDocumentState } from "./ydoc.js";

const MAX_NAME_LENGTH = 80;
const MAX_CONTENT_LENGTH = 1_000_000;
const DOCUMENT_COLUMNS =
  "d.id, d.title, d.folder_id, d.created_by, d.created_at, d.updated_at, d.visibility";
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

function accessibleDocumentRow(documentId, user, context = createAccessContext(user)) {
  const row = documentRow(documentId);
  if (!row) return null;
  return context.canAccessDocument(row, user) ? row : null;
}

function accessibleFolderRow(folderId, user, context = createAccessContext(user)) {
  const row = folderRow(folderId);
  if (!row) return null;
  return context.canAccessFolder(folderId, user) ? row : null;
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
      return document;
    });

  res.json({ folders, documents });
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

  notifyWorkspaceChanged({ reason: "folder-created", folderId: folder.id });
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
    parentId = nextParentId;
    changed = true;
  }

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
  notifyWorkspaceChanged({ reason: "folder-updated", folderId: folder.id });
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
  notifyWorkspaceChanged({
    reason: "folder-deleted",
    folderId: existing.id,
    documentIds: documents.map((row) => row.id),
  });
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
  notifyWorkspaceChanged({ reason: "folder-access", folderId: row.id });

  const fresh = folderRow(row.id);
  const freshContext = createAccessContext(req.user);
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

  notifyWorkspaceChanged({ reason: "document-created", documentId: document.id });
  res.status(201).json({ document });
});

workspaceRouter.get("/documents/:id", requireAuth, (req, res) => {
  const row = accessibleDocumentRow(req.params.id, req.user);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ document: documentForResponse(row, req.user) });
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
  notifyWorkspaceChanged({ reason: "document-access", documentId: row.id });

  const fresh = documentRow(row.id);
  const freshContext = createAccessContext(req.user);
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

  if (changed) {
    db.prepare("UPDATE documents SET title = ?, folder_id = ?, updated_at = ? WHERE id = ?")
      .run(title, folderId, Date.now(), existing.id);
    if (folderId !== (existing.folder_id ?? null)) {
      pruneDocumentConnections(existing.id);
    }
    notifyWorkspaceChanged({ reason: "document-updated", documentId: existing.id });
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

  db.prepare("DELETE FROM documents WHERE id = ?").run(existing.id);
  notifyWorkspaceChanged({ reason: "document-deleted", documentId: existing.id });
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
