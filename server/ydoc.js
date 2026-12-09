import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as Y from "yjs";
import { DOCS_DIR, ensureDataDirs } from "./config.js";

const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function documentStatePath(documentId) {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new Error("Invalid document id");
  }
  return path.join(DOCS_DIR, `${documentId}.bin`);
}

export async function readDocumentState(documentId) {
  try {
    return new Uint8Array(await fs.readFile(documentStatePath(documentId)));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Writes through a unique temporary file and renames it into place, so a crash
 * can never leave a half-written Yjs update behind.
 */
export async function writeDocumentState(documentId, state) {
  ensureDataDirs();
  const target = documentStatePath(documentId);
  const temp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;

  try {
    await fs.writeFile(temp, state);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function deleteDocumentStateFile(documentId) {
  await fs.rm(documentStatePath(documentId), { force: true });
}

export async function writeTextDocumentState(documentId, text) {
  const doc = new Y.Doc();
  try {
    if (text.length > 0) {
      doc.getText("content").insert(0, text);
    }
    await writeDocumentState(documentId, Y.encodeStateAsUpdate(doc));
  } finally {
    doc.destroy();
  }
}

/** Reads a document's Markdown from its persisted Yjs state. */
export async function readDocumentText(documentId) {
  const state = await readDocumentState(documentId);
  if (!state) return "";
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc.getText("content").toString();
  } finally {
    doc.destroy();
  }
}
