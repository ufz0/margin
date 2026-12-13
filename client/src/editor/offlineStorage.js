// Local copy of what the server does not have yet: the text typed while the
// connection is down. IndexedDB is the only storage that survives a reload, so this
// is what makes an offline session recoverable. Records are per document and are kept
// only until the server has the content: a completed sync drops them, and so does a
// change of the signed-in account, so one user's undelivered text is never restored
// under another's session.
//
// A record holds the whole encoded document. A partial update cannot be applied to an
// empty doc on its own: Yjs drops the items whose left/right references are missing.
const DB_NAME = "margin-offline";
const STORE = "documents";

let opening = null;

// Bumped by clearAllOfflineRecords. Writes scheduled before a clear carry the old
// generation and are dropped when they settle, so an unmount snapshot cannot land
// after the clear that supersedes it.
let clearGeneration = 0;

export function offlineGeneration() {
  return clearGeneration;
}

// IndexedDB is unavailable in some private-mode browsers. Every call then resolves
// to null and the editor keeps working with an in-memory session only.
function openStore() {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
  return opening;
}

function runTransaction(db, mode, body) {
  return new Promise((resolve) => {
    const transaction = db.transaction(STORE, mode);
    body(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => resolve(false);
    transaction.onabort = () => resolve(false);
  });
}

function readRecord(db, documentId) {
  return new Promise((resolve) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(documentId);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => resolve(null);
  });
}

/**
 * Reads what this document still holds locally. `state` is the encoded document as
 * this browser last saw it.
 */
export async function readOfflineRecord(documentId) {
  const db = await openStore();
  if (!db) return null;
  const record = await readRecord(db, documentId);
  if (!record) return null;
  return {
    id: record.id,
    // Entries come back as plain arrays or ArrayBuffers depending on the browser,
    // and Yjs needs a typed view over them.
    state: new Uint8Array(record.state ?? []),
    updatedAt: Number(record.updatedAt) || 0,
  };
}

export async function writeOfflineRecord(record, generation = clearGeneration) {
  // A write scheduled before a clear-all is stale by the time it settles.
  if (generation !== clearGeneration) return false;
  const db = await openStore();
  if (!db) return false;
  // The store key is the record's own id, so no key argument is passed.
  return runTransaction(db, "readwrite", (store) => store.put(record));
}

export async function clearOfflineRecord(documentId) {
  const db = await openStore();
  if (!db) return false;
  return runTransaction(db, "readwrite", (store) => store.delete(documentId));
}

/**
 * Discards every record, e.g. when the signed-in account changes: the buffer is per
 * document but not per user.
 */
export async function clearAllOfflineRecords() {
  clearGeneration += 1;
  const db = await openStore();
  if (!db) return false;
  return runTransaction(db, "readwrite", (store) => store.clear());
}
