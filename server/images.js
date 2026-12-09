import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as Y from "yjs";
import { IMAGES_DIR, ensureDataDirs } from "./config.js";
import { getDb } from "./db.js";
import { HttpError } from "./errors.js";
import { readDocumentState } from "./ydoc.js";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES_PER_DOCUMENT = 50;
const MAX_IMAGE_BYTES_PER_DOCUMENT = 50 * 1024 * 1024;
const MAX_IMAGES_PER_USER = 200;
const MAX_IMAGE_BYTES_PER_USER = 200 * 1024 * 1024;

const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const IMAGE_FILE_PATTERN = /^([A-Za-z0-9_-]{1,128})\.(png|jpg|gif|webp)$/i;
const UPLOAD_GRACE_MS = 5_000;
const cleanupTimers = new Map();

const IMAGE_TYPES = {
  png: { extension: "png", contentType: "image/png" },
  jpg: { extension: "jpg", contentType: "image/jpeg" },
  gif: { extension: "gif", contentType: "image/gif" },
  webp: { extension: "webp", contentType: "image/webp" },
};

function assertDocumentId(documentId) {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new HttpError(400, "Invalid document id.");
  }
}

function imageDirectory(documentId) {
  assertDocumentId(documentId);
  return path.join(IMAGES_DIR, documentId);
}

function imagePath(documentId, imageId, extension) {
  return path.join(imageDirectory(documentId), `${imageId}.${extension}`);
}

export function imageUrl(documentId, imageId, extension) {
  return `/api/documents/${documentId}/images/${imageId}.${extension}`;
}

function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return IMAGE_TYPES.png;
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return IMAGE_TYPES.jpg;
  }

  const head = buffer.subarray(0, 12).toString("ascii");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return IMAGE_TYPES.gif;
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return IMAGE_TYPES.webp;

  return null;
}

export async function saveDocumentImage(
  documentId,
  buffer,
  originalName = "",
  userId = null,
) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new HttpError(400, "Choose an image to upload.");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, "Images must be 10 MB or smaller.");
  }

  const type = detectImage(buffer);
  if (!type) {
    throw new HttpError(415, "Upload a PNG, JPEG, GIF, or WebP image.");
  }

  ensureDataDirs();
  const directory = imageDirectory(documentId);
  const id = randomUUID();
  const target = path.join(directory, `${id}.${type.extension}`);
  const db = getDb();

  // Anything that awaits must happen before the quota check. node:sqlite is
  // synchronous, so with no await between the usage query and the INSERT below
  // concurrent uploads cannot all observe the same "under quota" snapshot.
  await fs.mkdir(directory, { recursive: true });

  const documentUsage = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS total
       FROM document_images WHERE document_id = ?`,
    )
    .get(documentId);
  if (
    documentUsage.count >= MAX_IMAGES_PER_DOCUMENT ||
    documentUsage.total + buffer.length > MAX_IMAGE_BYTES_PER_DOCUMENT
  ) {
    throw new HttpError(413, "This document has reached its image storage limit.");
  }

  if (userId) {
    const userUsage = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(i.size), 0) AS total
         FROM document_images i
         JOIN documents d ON d.id = i.document_id
         WHERE d.created_by = ?`,
      )
      .get(userId);
    if (
      userUsage.count >= MAX_IMAGES_PER_USER ||
      userUsage.total + buffer.length > MAX_IMAGE_BYTES_PER_USER
    ) {
      throw new HttpError(413, "Your account has reached its image storage limit.");
    }
  }

  db.prepare(
    `INSERT INTO document_images
       (id, document_id, extension, content_type, size, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, documentId, type.extension, type.contentType, buffer.length, Date.now());

  try {
    await fs.writeFile(target, buffer);
  } catch (error) {
    db.prepare("DELETE FROM document_images WHERE id = ?").run(id);
    throw error;
  }

  // Remove the file again if no Markdown ever references it.
  scheduleImageCleanup(documentId, UPLOAD_GRACE_MS + 250);

  return {
    id,
    url: imageUrl(documentId, id, type.extension),
    contentType: type.contentType,
    size: buffer.length,
    name: String(originalName || "").slice(0, 160),
  };
}

export async function openDocumentImage(documentId, filename) {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) return null;
  const match = IMAGE_FILE_PATTERN.exec(filename);
  if (!match) return null;

  const row = getDb()
    .prepare(
      `SELECT id, document_id, extension, content_type
       FROM document_images
       WHERE id = ? AND document_id = ?`,
    )
    .get(match[1], documentId);
  if (!row || row.extension !== match[2].toLowerCase()) return null;

  const filePath = imagePath(documentId, row.id, row.extension);
  try {
    await fs.access(filePath);
  } catch {
    return null;
  }

  return { ...row, filePath };
}

export async function cleanupDocumentImages(documentId, content) {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) return;
  const db = getDb();
  const rows = db
    .prepare("SELECT id, extension, created_at FROM document_images WHERE document_id = ?")
    .all(documentId);
  if (rows.length === 0) return;

  const now = Date.now();
  let nextCheck = Infinity;

  for (const row of rows) {
    const reference = imageUrl(documentId, row.id, row.extension);
    if (content.includes(reference)) continue;

    const age = now - row.created_at;
    if (age < UPLOAD_GRACE_MS) {
      nextCheck = Math.min(nextCheck, UPLOAD_GRACE_MS - age + 250);
      continue;
    }

    await fs
      .rm(imagePath(documentId, row.id, row.extension), { force: true })
      .catch(() => {});
    db.prepare("DELETE FROM document_images WHERE id = ? AND document_id = ?").run(
      row.id,
      documentId,
    );
  }

  if (nextCheck < Infinity) scheduleImageCleanup(documentId, nextCheck);
}

function scheduleImageCleanup(documentId, delay) {
  if (cleanupTimers.has(documentId)) return;
  const timer = setTimeout(async () => {
    cleanupTimers.delete(documentId);
    try {
      const state = await readDocumentState(documentId);
      if (!state) return;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, state);
        await cleanupDocumentImages(documentId, doc.getText("content").toString());
      } finally {
        doc.destroy();
      }
    } catch (error) {
      console.error(`[images] Could not clean up ${documentId}: ${error.message}`);
    }
  }, Math.max(500, delay));
  timer.unref?.();
  cleanupTimers.set(documentId, timer);
}

export async function deleteDocumentImages(documentId) {
  const timer = cleanupTimers.get(documentId);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(documentId);
  }

  if (!DOCUMENT_ID_PATTERN.test(documentId)) return;
  getDb().prepare("DELETE FROM document_images WHERE document_id = ?").run(documentId);
  await fs.rm(imageDirectory(documentId), { recursive: true, force: true }).catch(() => {});
}
