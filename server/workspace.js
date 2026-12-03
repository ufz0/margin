import { randomUUID } from "node:crypto";
import { Router } from "express";
import { deleteDocumentState } from "./collab.js";
import { getDb, toDocument, toFolder, toUser } from "./db.js";
import { HttpError } from "./errors.js";
import { requireAuth } from "./auth.js";
import { writeTextDocumentState } from "./ydoc.js";

const MAX_NAME_LENGTH = 80;

export const workspaceRouter = Router();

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

workspaceRouter.get("/tree", requireAuth, (_req, res) => {
  const db = getDb();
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
      `SELECT id, title, folder_id, created_by, created_at, updated_at
       FROM documents
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .all()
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
       SELECT d.id FROM documents d JOIN subtree s ON d.folder_id = s.id`,
    )
    .all(existing.id);

  // Foreign keys cascade through subfolders and their documents.
  db.prepare("DELETE FROM folders WHERE id = ?").run(existing.id);
  await cleanupDocumentStates(documents.map((row) => row.id));

  res.status(204).end();
});

workspaceRouter.post("/documents", requireAuth, async (req, res) => {
  const { title, content } = newDocumentTitle(req.body?.title);
  const folderId = readFolderId(req.body);
  assertFolderExists(folderId, "Folder not found.");

  const now = Date.now();
  const document = {
    id: randomUUID(),
    title,
    folderId,
    createdBy: req.user.id,
    createdAt: now,
    updatedAt: now,
  };

  const db = getDb();
  db.prepare(
    `INSERT INTO documents (id, title, folder_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    document.id,
    document.title,
    document.folderId,
    document.createdBy,
    document.createdAt,
    document.updatedAt,
  );

  try {
    await writeTextDocumentState(document.id, content);
  } catch (error) {
    db.prepare("DELETE FROM documents WHERE id = ?").run(document.id);
    throw error;
  }

  res.status(201).json({ document });
});

workspaceRouter.get("/documents/:id", requireAuth, (req, res) => {
  const row = getDb()
    .prepare(
      `SELECT id, title, folder_id, created_by, created_at, updated_at
       FROM documents WHERE id = ?`,
    )
    .get(req.params.id);
  if (!row) throw new HttpError(404, "Document not found.");
  res.json({ document: toDocument(row) });
});

workspaceRouter.patch("/documents/:id", requireAuth, (req, res) => {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, title, folder_id, created_by, created_at, updated_at
       FROM documents WHERE id = ?`,
    )
    .get(req.params.id);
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

  const document = db
    .prepare(
      `SELECT id, title, folder_id, created_by, created_at, updated_at
       FROM documents WHERE id = ?`,
    )
    .get(existing.id);

  res.json({ document: toDocument(document) });
});

workspaceRouter.delete("/documents/:id", requireAuth, async (req, res) => {
  const db = getDb();
  const existing = db.prepare("SELECT id FROM documents WHERE id = ?").get(req.params.id);
  if (!existing) throw new HttpError(404, "Document not found.");

  db.prepare("DELETE FROM documents WHERE id = ?").run(existing.id);
  await cleanupDocumentStates([existing.id]);

  res.status(204).end();
});

workspaceRouter.get("/users", requireAuth, (_req, res) => {
  const users = getDb()
    .prepare(
      `SELECT id, username, color, is_admin, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);

  res.json({ users });
});
