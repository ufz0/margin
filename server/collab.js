import { WebSocket, WebSocketServer } from "ws";
import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { createAccessContext } from "./access.js";
import { authenticateUpgrade, getUserForSession } from "./auth.js";
import { SESSION_SWEEP_MS } from "./config.js";
import { getDb, indexDocumentSearch } from "./db.js";
import { cleanupDocumentImages } from "./images.js";
import {
  deleteDocumentStateFile,
  readDocumentState,
  writeDocumentState,
} from "./ydoc.js";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;
const SAVE_DEBOUNCE_MS = 500;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const MAX_DOCUMENT_TEXT_LENGTH = 2_000_000;
const MAX_DOCUMENT_STATE_BYTES = 4 * 1024 * 1024;
const FALLBACK_COLOR = "#8b877c";

const rooms = new Map();
let wss = null;
let httpServerRef = null;

function createRoom(documentId) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  // The server itself is not a participant, so it must not appear in presence.
  awareness.setLocalState(null);

  const room = {
    id: documentId,
    doc,
    awareness,
    conns: new Map(),
    users: new Map(),
    saveTimer: null,
    saveChain: Promise.resolve(),
    sessionTimer: null,
    overQuota: false,
    ready: null,
    deleted: false,
    closing: false,
  };

  room.ready = loadRoom(room);
  room.sessionTimer = setInterval(() => sweepSessions(room), SESSION_SWEEP_MS);
  room.sessionTimer.unref?.();
  return room;
}

/** Rewrites presence to the authenticated account so users cannot impersonate. */
function serverPresence(user) {
  const color = /^#[0-9a-f]{6}$/i.test(user?.color ?? "")
    ? user.color
    : FALLBACK_COLOR;
  return {
    id: user.id,
    username: user.username,
    name: user.username,
    color,
    colorLight: `${color}33`,
    hasAvatar: Boolean(user?.hasAvatar),
  };
}

/** Closes sockets whose session was revoked or whose document access changed. */
function sweepSessions(room) {
  if (room.deleted || room.closing || room.conns.size === 0) return;

  let row;
  let context;
  try {
    row = getDb()
      .prepare(
        "SELECT id, folder_id, created_by, visibility FROM documents WHERE id = ?",
      )
      .get(room.id);
    context = createAccessContext();
  } catch (error) {
    console.error(`[collab] Session sweep failed for ${room.id}: ${error.message}`);
    return;
  }

  // The session record ({ user, token }) lives in room.users; room.conns only
  // holds the client ids each socket controls.
  for (const [ws, connection] of room.users) {
    let currentUser;
    try {
      currentUser = getUserForSession(connection.token);
    } catch (error) {
      // A transient database error must not close healthy sockets or take the
      // server down; the next sweep re-checks.
      console.error(
        `[collab] Session sweep lookup failed for ${room.id}: ${error.message}`,
      );
      continue;
    }
    if (!currentUser) {
      try {
        ws.close(4401, "Session ended");
      } catch {
        // Already closing.
      }
      continue;
    }
    if (!row || !context.canAccessDocument(row, currentUser)) {
      try {
        ws.close(4403, "Access removed");
      } catch {
        // Already closing.
      }
      continue;
    }
    room.users.set(ws, { ...connection, user: currentUser });
  }
}

async function loadRoom(room) {
  try {
    const state = await readDocumentState(room.id);
    if (state && state.byteLength > 0) {
      Y.applyUpdate(room.doc, state, "disk");
    }
  } catch (error) {
    console.error(`[collab] Could not load ${room.id}: ${error.message}`);
  }

  room.doc.on("update", (update, origin) => {
    if (room.deleted || room.closing || room.overQuota) return;

    if (room.doc.getText("content").length > MAX_DOCUMENT_TEXT_LENGTH) {
      room.overQuota = true;
      for (const conn of room.conns.keys()) {
        try {
          conn.close(1013, "Document is too large");
        } catch {
          // Already closing.
        }
      }
      return;
    }

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    for (const conn of room.conns.keys()) {
      if (conn !== origin) safeSend(conn, payload);
    }

    scheduleSave(room);
  });

  room.awareness.on("update", ({ added, updated, removed }, origin) => {
    if (room.deleted || room.closing) return;

    const connection = room.users.get(origin);
    const controlled = connection ? room.conns.get(origin) : null;
    if (controlled) {
      for (const clientId of added) controlled.add(clientId);
      for (const clientId of updated) controlled.add(clientId);
      for (const clientId of removed) controlled.delete(clientId);
    }

    // Presence fields are client supplied; replace identity and color with the
    // authenticated account before relaying so nobody can impersonate a peer.
    if (connection) {
      for (const clientId of [...added, ...updated]) {
        const state = room.awareness.getStates().get(clientId);
        if (state) state.user = serverPresence(connection.user);
      }
    }

    const changedClients = [...added, ...updated, ...removed];
    if (changedClients.length === 0) return;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, changedClients),
    );
    const payload = encoding.toUint8Array(encoder);
    for (const conn of room.conns.keys()) safeSend(conn, payload);
  });
}

function getRoom(documentId) {
  let room = rooms.get(documentId);
  if (!room) {
    room = createRoom(documentId);
    rooms.set(documentId, room);
  }
  return room;
}

function safeSend(ws, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(payload);
  } catch {
    // The close event will clean the connection up.
  }
}

function scheduleSave(room) {
  if (room.deleted || room.closing) return;
  if (room.saveTimer) clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null;
    queueSave(room);
  }, SAVE_DEBOUNCE_MS);
}

function queueSave(room) {
  if (room.overQuota) return Promise.resolve();
  const state = Y.encodeStateAsUpdate(room.doc);
  if (state.byteLength > MAX_DOCUMENT_STATE_BYTES) {
    room.overQuota = true;
    for (const ws of room.conns.keys()) {
      try {
        ws.close(1013, "Document is too large");
      } catch {
        // Already closing.
      }
    }
    return Promise.resolve();
  }
  room.saveChain = room.saveChain
    .catch(() => {})
    .then(async () => {
      await writeDocumentState(room.id, state);
      const text = room.doc.getText("content").toString();
      // A document can be deleted while this save is queued, so the search
      // index is only refreshed for documents that still exist.
      if (!room.deleted) indexDocumentSearch(room.id, text);
      await cleanupDocumentImages(room.id, text).catch((error) => {
        console.error(`[collab] Could not clean up images for ${room.id}: ${error.message}`);
      });
    })
    .catch((error) => {
      console.error(`[collab] Could not save ${room.id}: ${error.message}`);
    });
  return room.saveChain;
}

async function finalizeIfEmpty(room) {
  await room.ready;
  if (
    room.conns.size !== 0 ||
    room.deleted ||
    room.closing ||
    rooms.get(room.id) !== room
  ) {
    return;
  }

  if (room.saveTimer) {
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
  }
  await queueSave(room);

  if (
    room.conns.size !== 0 ||
    room.deleted ||
    room.closing ||
    rooms.get(room.id) !== room
  ) {
    return;
  }

  room.closing = true;
  rooms.delete(room.id);
  if (room.sessionTimer) clearInterval(room.sessionTimer);
  room.awareness.destroy();
  room.doc.destroy();
}

function handleClose(room, ws) {
  if (!room.conns.has(ws)) return;
  const controlled = room.conns.get(ws);
  room.conns.delete(ws);
  room.users.delete(ws);

  if (!room.deleted && !room.closing && controlled && controlled.size > 0) {
    awarenessProtocol.removeAwarenessStates(
      room.awareness,
      [...controlled],
      null,
    );
  }

  void finalizeIfEmpty(room).catch((error) => {
    console.error(`[collab] Could not close ${room.id}: ${error.message}`);
  });
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Buffer.concat(data);
  return null;
}

function handleMessage(room, ws, data) {
  const bytes = toBytes(data);
  if (!bytes) return;

  try {
    const decoder = decoding.createDecoder(bytes);
    const messageType = decoding.readVarUint(decoder);

    switch (messageType) {
      case MESSAGE_SYNC: {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
        if (encoding.length(encoder) > 1) {
          safeSend(ws, encoding.toUint8Array(encoder));
        }
        break;
      }
      case MESSAGE_QUERY_AWARENESS: {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(
            room.awareness,
            [...room.awareness.getStates().keys()],
          ),
        );
        safeSend(ws, encoding.toUint8Array(encoder));
        break;
      }
      case MESSAGE_AWARENESS: {
        awarenessProtocol.applyAwarenessUpdate(
          room.awareness,
          decoding.readVarUint8Array(decoder),
          ws,
        );
        break;
      }
      default:
        // Unknown message types (including y-protocols auth) are ignored.
        break;
    }
  } catch (error) {
    console.warn(`[collab] Ignored malformed message for ${room.id}: ${error.message}`);
  }
}

function sendSyncStep1(room, ws) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, room.doc);
  safeSend(ws, encoding.toUint8Array(encoder));
}

function sendAwarenessSnapshot(room, ws) {
  const clientIds = [...room.awareness.getStates().keys()];
  if (clientIds.length === 0) return;

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(
    encoder,
    awarenessProtocol.encodeAwarenessUpdate(room.awareness, clientIds),
  );
  safeSend(ws, encoding.toUint8Array(encoder));
}

function setupConnection(ws, documentId, user, token) {
  const room = getRoom(documentId);
  room.conns.set(ws, new Set());
  room.users.set(ws, { user, token });

  let ready = false;
  const pending = [];

  ws.on("message", (data) => {
    if (ready) handleMessage(room, ws, data);
    else pending.push(data);
  });
  ws.on("close", () => handleClose(room, ws));
  ws.on("error", () => {
    // `ws` emits close after an error; nothing useful to send here.
  });

  room.ready
    .then(() => {
      if (room.deleted || room.closing || rooms.get(room.id) !== room) {
        try {
          ws.close(4404, "Document not found");
        } catch {
          // Already closing.
        }
        handleClose(room, ws);
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) {
        handleClose(room, ws);
        return;
      }

      ready = true;
      sendSyncStep1(room, ws);
      sendAwarenessSnapshot(room, ws);
      for (const data of pending) handleMessage(room, ws, data);
      pending.length = 0;
    })
    .catch((error) => {
      console.error(`[collab] Could not start ${documentId}: ${error.message}`);
      try {
        ws.close(1011, "Collaboration unavailable");
      } catch {
        // Already closing.
      }
    });
}

/** Returns the freshest text for an open document, or null when no room exists. */
export async function readLiveDocumentText(documentId) {
  const room = rooms.get(documentId);
  if (!room) return null;
  try {
    await room.ready;
  } catch {
    return null;
  }
  if (room.deleted || room.closing) return null;
  return room.doc.getText("content").toString();
}

export async function deleteDocumentState(documentId) {
  const room = rooms.get(documentId);
  if (room) {
    room.deleted = true;
    rooms.delete(documentId);
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }

    for (const ws of [...room.conns.keys()]) {
      try {
        ws.close(4404, "Document deleted");
      } catch {
        // Already closing.
      }
    }
    room.conns.clear();
    room.users.clear();

    await room.ready.catch(() => {});
    await room.saveChain.catch(() => {});
    room.closing = true;
    if (room.sessionTimer) clearInterval(room.sessionTimer);
    room.awareness.destroy();
    room.doc.destroy();
  }

  await deleteDocumentStateFile(documentId);
}

/**
 * Closes connections whose user can no longer open a document after its
 * access settings changed.
 */
export function pruneDocumentConnections(documentId) {
  const room = rooms.get(documentId);
  if (!room) return;

  const row = getDb()
    .prepare(
      "SELECT id, folder_id, created_by, visibility FROM documents WHERE id = ?",
    )
    .get(documentId);
  const context = createAccessContext();

  for (const [ws, connection] of room.users) {
    if (row && context.canAccessDocument(row, connection.user)) continue;
    try {
      ws.close(row ? 4403 : 4404, row ? "Access removed" : "Document not found");
    } catch {
      // The close handler will clean the connection up.
    }
  }
}

/** Re-evaluates every open document inside a folder after its ACL changes. */
export function pruneFolderConnections(folderId) {
  const db = getDb();
  const documents = db
    .prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT id FROM folders WHERE id = ?
         UNION ALL
         SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
       )
       SELECT d.id FROM documents d JOIN subtree s ON d.folder_id = s.id`,
    )
    .all(folderId);

  for (const document of documents) pruneDocumentConnections(document.id);
}

/** Closes every collaboration socket belonging to an account. */
export function closeUserConnections(
  userId,
  reason = "Account unavailable",
  code = 4401,
) {
  if (!userId) return;
  for (const room of rooms.values()) {
    for (const [ws, connection] of room.users) {
      if (connection.user?.id !== userId) continue;
      try {
        ws.close(code, reason);
      } catch {
        // The close handler will clean the connection up.
      }
    }
  }
}

/** Closes sockets created from a specific session, used immediately on logout. */
export function closeSessionConnections(token, reason = "Signed out") {
  if (!token) return;
  for (const room of rooms.values()) {
    for (const [ws, connection] of room.users) {
      if (connection.token !== token) continue;
      try {
        ws.close(4401, reason);
      } catch {
        // The close handler will clean the connection up.
      }
    }
  }
}

function rejectUpgrade(socket, status, message) {
  try {
    socket.end(
      `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  } catch {
    socket.destroy();
  }
}

function upgradeOriginAllowed(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const hosts = [request.headers.host, request.headers["x-forwarded-host"]].filter(Boolean);
    return hosts.includes(url.host);
  } catch {
    return false;
  }
}

function handleUpgrade(request, socket, head) {
  let pathname;
  try {
    pathname = new URL(request.url, "http://localhost").pathname;
  } catch {
    rejectUpgrade(socket, 400, "Bad Request");
    return;
  }

  if (!upgradeOriginAllowed(request)) {
    rejectUpgrade(socket, 403, "Forbidden");
    return;
  }

  const match = /^\/collab\/([^/]+)\/?$/.exec(pathname);
  if (!match) {
    rejectUpgrade(socket, 404, "Not Found");
    return;
  }

  let documentId;
  try {
    documentId = decodeURIComponent(match[1]);
  } catch {
    rejectUpgrade(socket, 400, "Bad Request");
    return;
  }

  let auth = null;
  try {
    auth = authenticateUpgrade(request);
  } catch (error) {
    console.error(`[collab] Session lookup failed: ${error.message}`);
  }

  let document = null;
  if (auth?.user) {
    try {
      const row = getDb()
        .prepare(
          "SELECT id, folder_id, created_by, visibility FROM documents WHERE id = ?",
        )
        .get(documentId);
      if (row && createAccessContext().canAccessDocument(row, auth.user)) {
        document = row;
      }
    } catch (error) {
      console.error(`[collab] Document lookup failed: ${error.message}`);
    }
  }

  try {
    wss.handleUpgrade(request, socket, head, (ws) => {
      if (!auth?.user) {
        ws.close(4401, "Not signed in");
        return;
      }
      if (auth.user.mustChangePassword) {
        ws.close(4403, "Temporary password must be changed");
        return;
      }
      if (!document) {
        ws.close(4404, "Document not found");
        return;
      }
      setupConnection(ws, documentId, auth.user, auth.token);
    });
  } catch (error) {
    console.error(`[collab] Upgrade failed: ${error.message}`);
    socket.destroy();
  }
}

export function attachCollab(httpServer) {
  if (wss) throw new Error("Collaboration server is already attached");

  httpServerRef = httpServer;
  wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  httpServer.on("upgrade", handleUpgrade);

  return { close: closeCollab };
}

export async function closeCollab() {
  if (httpServerRef) {
    httpServerRef.off("upgrade", handleUpgrade);
    httpServerRef = null;
  }

  const openRooms = [...rooms.values()];
  rooms.clear();

  await Promise.all(
    openRooms.map(async (room) => {
      room.closing = true;
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }

      for (const ws of room.conns.keys()) {
        try {
          ws.close(1001, "Server shutting down");
        } catch {
          // Already closing.
        }
      }
      room.conns.clear();
      room.users.clear();
      if (room.sessionTimer) clearInterval(room.sessionTimer);

      await room.ready.catch(() => {});
      await queueSave(room);
      room.awareness.destroy();
      room.doc.destroy();
    }),
  );

  if (wss) {
    const server = wss;
    wss = null;

    for (const ws of server.clients) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        // Already closing.
      }
    }

    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        for (const ws of server.clients) ws.terminate();
        resolve();
      }, 500);
      timer.unref?.();

      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
