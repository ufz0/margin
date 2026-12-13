import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import {
  clearOfflineRecord,
  offlineGeneration,
  readOfflineRecord,
  writeOfflineRecord,
} from "./offlineStorage.js";

const FALLBACK_COLOR = "#8b877c";
const CACHE_ORIGIN = "offline-cache";
const STORE_WRITE_DEBOUNCE_MS = 200;
const RECOVERY_CHECK_MS = 5000;

function collabUrl() {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.host}/collab`;
}

function presenceFor(user) {
  const color = user?.color || FALLBACK_COLOR;
  const colorLight = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)
    ? `${color}33`
    : /^#([0-9a-f]{8})$/i.test(color)
      ? color
      : "rgba(217, 119, 87, 0.2)";

  return {
    id: user?.id,
    username: user?.username,
    name: user?.username,
    color,
    colorLight,
    // Matches the presence the collab server broadcasts, so a peer can tell
    // whether to fetch this account's picture or fall back to initials.
    hasAvatar: Boolean(user?.hasAvatar),
  };
}

function collectCollaborators(provider, selfId) {
  const awareness = provider?.awareness;
  if (!awareness) return [];

  const byUser = new Map();

  awareness.getStates().forEach((state, clientId) => {
    const person = state?.user;
    if (!person?.id || !person.username) return;

    const entry = {
      id: person.id,
      username: person.username,
      color: person.color || FALLBACK_COLOR,
      hasAvatar: Boolean(person.hasAvatar),
      clientId,
    };

    const existing = byUser.get(entry.id);
    // Two tabs for the same account: prefer this tab's own presence entry.
    if (!existing || clientId === awareness.clientID) {
      byUser.set(entry.id, entry);
    }
  });

  return Array.from(byUser.values()).sort((a, b) => {
    if (a.id === selfId) return -1;
    if (b.id === selfId) return 1;
    return a.username.localeCompare(b.username, undefined, { sensitivity: "base" });
  });
}

function sameCollaborators(a, b) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (
      left.id !== right.id ||
      left.username !== right.username ||
      left.color !== right.color ||
      left.hasAvatar !== right.hasAvatar ||
      left.clientId !== right.clientId
    ) {
      return false;
    }
  }
  return true;
}

function buildConnection(status, synced, connectionError, closedInfo) {
  if (closedInfo) {
    if (closedInfo.code === 4404) {
      return {
        key: "closed",
        label: "Offline",
        tone: "danger",
        title: "This document is no longer available. Anything you type stays on this device.",
      };
    }
    if (closedInfo.code === 4403) {
      return {
        key: "closed",
        label: "Offline",
        tone: "danger",
        title: "You no longer have access to this document.",
      };
    }
    if (closedInfo.code === 4401) {
      return {
        key: "closed",
        label: "Offline",
        tone: "danger",
        title: "Your session ended. Sign in again to sync changes.",
      };
    }
    return {
      key: "closed",
      label: "Offline",
      tone: "danger",
      title: "The collaboration connection closed. Changes stay on this device.",
    };
  }

  if (status === "connected" && synced) {
    return {
      key: "saved",
      label: "Saved",
      tone: "success",
      title: "All changes are synced with the server.",
    };
  }

  if (status === "connected" || status === "connecting") {
    if (connectionError) {
      return {
        key: "offline",
        label: "Offline",
        tone: "danger",
        title: "Can't reach the collaboration server. Changes are stored on this device and will sync when it returns.",
      };
    }
    return {
      key: "syncing",
      label: "Syncing",
      tone: "syncing",
      title: "Connecting and loading the latest changes.",
    };
  }

  return {
    key: "offline",
    label: "Offline",
    tone: "danger",
    title: "Changes are stored on this device and will sync when the connection returns.",
  };
}

/**
 * Owns the Y.Doc, WebSocket provider and awareness for one document, plus the local
 * buffer that keeps edits made while offline until the server has them. A new
 * document id always gets a fresh doc/provider pair; the hook is defensive about
 * React StrictMode mounting effects twice in development.
 */
export function useCollaboration({ documentId, user }) {
  const [session, setSession] = useState(null);
  const [text, setText] = useState("");
  const [collaborators, setCollaborators] = useState([]);
  const [status, setStatus] = useState("connecting");
  const [synced, setSynced] = useState(false);
  const [everSynced, setEverSynced] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const [closedInfo, setClosedInfo] = useState(null);

  const userRef = useRef(user);
  const providerRef = useRef(null);
  const docIdRef = useRef(documentId);

  // Keep awareness in sync when the signed-in user changes without
  // tearing down the websocket connection.
  useEffect(() => {
    userRef.current = user;
    const provider = providerRef.current;
    if (provider && user?.id) {
      provider.awareness.setLocalStateField("user", presenceFor(user));
    }
  }, [user]);

  useEffect(() => {
    if (!documentId) {
      setSession(null);
      return undefined;
    }

    // A leaked provider from an interrupted mount must not survive.
    if (providerRef.current) {
      providerRef.current.destroy();
      providerRef.current = null;
    }

    if (docIdRef.current !== documentId) {
      docIdRef.current = documentId;
      setEverSynced(false);
      setClosedInfo(null);
    }

    const ydoc = new Y.Doc();
    const ytext = ydoc.getText("content");
    let provider;

    try {
      provider = new WebsocketProvider(collabUrl(), documentId, ydoc);
    } catch (error) {
      ydoc.destroy();
      setSession(null);
      setStatus("disconnected");
      setSynced(false);
      setConnectionError(true);
      return undefined;
    }

    providerRef.current = provider;
    let disposed = false;

    // Only what the server does not have is kept here, so a reload can still restore
    // it. While the socket is unusable that means writing the document state to the
    // browser; once a sync completes the buffer is dropped, because the reconnect
    // handshake has carried it to the server.
    let buffered = false;
    // Terminal close codes (session ended, access removed, document gone): the
    // recovery net below deliberately leaves these closed.
    let terminalClosed = false;
    let writeChain = Promise.resolve();
    let writeTimer = 0;

    const storeBuffer = (snapshot) => {
      // The generation is captured when the write is scheduled, not when it settles:
      // a clear-all that happens in between must win over this snapshot.
      const generation = offlineGeneration();
      writeChain = writeChain
        .then(() =>
          writeOfflineRecord({ id: documentId, state: snapshot, updatedAt: Date.now() }, generation),
        )
        .catch(() => {});
    };

    const scheduleStore = () => {
      if (writeTimer) window.clearTimeout(writeTimer);
      writeTimer = window.setTimeout(() => {
        writeTimer = 0;
        storeBuffer(Y.encodeStateAsUpdate(ydoc));
      }, STORE_WRITE_DEBOUNCE_MS);
    };

    // Delivery on reconnect is the provider's job: the server sends a SyncStep1 on
    // every connection and the provider answers with the diff of everything the
    // server is missing, so the record is bookkeeping. Once a sync completes the
    // content is on its way (or already there) and the record can go. A pending
    // debounce write is cancelled with it — otherwise it would re-create a record
    // for content the server already has.
    const dropBuffer = () => {
      if (writeTimer) {
        window.clearTimeout(writeTimer);
        writeTimer = 0;
      }
      if (!buffered) return;
      buffered = false;
      writeChain = writeChain.then(() => clearOfflineRecord(documentId)).catch(() => {});
    };

    // Updates arriving from the provider are already on the server; only what is typed
    // here while the connection is unusable needs buffering. A socket can still claim
    // to be synced while the browser knows the network is gone — those edits cannot
    // reach the server either, so they are buffered as well.
    const handleDocUpdate = (update, origin) => {
      if (
        origin === provider ||
        origin === CACHE_ORIGIN ||
        (provider.synced && navigator.onLine)
      ) {
        return;
      }
      buffered = true;
      scheduleStore();
    };

    const updateCollaborators = () => {
      const next = collectCollaborators(provider, userRef.current?.id);
      setCollaborators((previous) => (sameCollaborators(previous, next) ? previous : next));
    };

    const handleText = () => {
      setText(ytext.toString());
    };

    const handleStatus = (event) => {
      const next = event?.status;
      if (next === "connected") {
        setStatus("connected");
        setConnectionError(false);
      } else if (next === "disconnected") {
        setStatus("disconnected");
        setSynced(false);
      } else if (next === "connecting") {
        setStatus("connecting");
      }
    };

    const handleSync = (isSynced) => {
      setSynced(Boolean(isSynced));
      if (isSynced) {
        setEverSynced(true);
        setConnectionError(false);
        setClosedInfo(null);
        terminalClosed = false;
        dropBuffer();
      }
    };

    const handleConnectionError = () => {
      setConnectionError(true);
    };

    const handleClose = (event) => {
      const code = event && typeof event === "object" ? event.code : undefined;
      if (code === 4401 || code === 4403 || code === 4404) {
        terminalClosed = true;
        setClosedInfo({ code, reason: event.reason || "" });
        setStatus("disconnected");
        setSynced(false);
        setConnectionError(false);
        return;
      }
      if (!provider.wsconnected) {
        setStatus("disconnected");
        setSynced(false);
      }
    };

    if (userRef.current?.id) {
      provider.awareness.setLocalStateField("user", presenceFor(userRef.current));
    }

    ytext.observe(handleText);
    ydoc.on("update", handleDocUpdate);
    provider.on("status", handleStatus);
    provider.on("sync", handleSync);
    provider.on("connection-error", handleConnectionError);
    provider.on("connection-close", handleClose);
    provider.on("closed", handleClose);
    provider.awareness.on("change", updateCollaborators);
    provider.awareness.on("update", updateCollaborators);

    // A socket can still look open minutes after the network went away, so the
    // browser's own signal is what makes the offline status immediate and the
    // reconnect deterministic.
    const handleBrowserOffline = () => provider.disconnect();
    const handleBrowserOnline = () => provider.connect();
    window.addEventListener("offline", handleBrowserOffline);
    window.addEventListener("online", handleBrowserOnline);
    if (!navigator.onLine) provider.disconnect();

    // The `online` event is the fast path, but browsers occasionally miss it —
    // after sleep/wake or an interface change the tab can sit disconnected with
    // the provider's `shouldConnect` false and no further signal. This net
    // reconnects whenever the provider is idle while the browser says the network
    // is back, so a disconnect can never strand the tab until a manual reload.
    // Terminal closes (session ended, access removed, document gone) stay closed.
    const recoveryTimer = window.setInterval(() => {
      if (disposed || terminalClosed || !navigator.onLine) return;
      if (provider.wsconnected || provider.wsconnecting) return;
      provider.connect();
    }, RECOVERY_CHECK_MS);

    setSession({ ydoc, provider, ytext });
    setText(ytext.toString());
    setStatus("connecting");
    setSynced(provider.synced);
    setConnectionError(false);
    setClosedInfo(null);
    updateCollaborators();

    readOfflineRecord(documentId)
      .then((record) => {
        if (disposed || !record || record.state.length === 0) return;
        Y.applyUpdate(ydoc, record.state, CACHE_ORIGIN);
        buffered = true;
        // The sync event may have fired while the record was loading; otherwise the
        // next sync drops the record once the handshake has carried the content.
        if (provider.synced) dropBuffer();
      })
      .catch(() => {});

    return () => {
      if (disposed) return;
      disposed = true;

      if (writeTimer) {
        window.clearTimeout(writeTimer);
        writeTimer = 0;
      }
      // Anything typed but not sent has to stay in the browser when this mount ends,
      // so the snapshot is taken before the document is destroyed.
      if (buffered) storeBuffer(Y.encodeStateAsUpdate(ydoc));

      window.clearInterval(recoveryTimer);
      window.removeEventListener("offline", handleBrowserOffline);
      window.removeEventListener("online", handleBrowserOnline);
      ytext.unobserve(handleText);
      ydoc.off("update", handleDocUpdate);
      provider.awareness.off("change", updateCollaborators);
      provider.awareness.off("update", updateCollaborators);
      provider.off("status", handleStatus);
      provider.off("sync", handleSync);
      provider.off("connection-error", handleConnectionError);
      provider.off("connection-close", handleClose);
      provider.off("closed", handleClose);

      provider.destroy();
      ydoc.destroy();
      if (providerRef.current === provider) providerRef.current = null;
      setSession((current) => (current?.provider === provider ? null : current));
    };
  }, [documentId]);

  const connection = useMemo(
    () => buildConnection(status, synced, connectionError, closedInfo),
    [status, synced, connectionError, closedInfo],
  );

  return {
    ready: Boolean(session),
    ytext: session?.ytext ?? null,
    provider: session?.provider ?? null,
    text,
    collaborators,
    synced,
    everSynced,
    connection,
  };
}
