import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const FALLBACK_COLOR = "#8b877c";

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
        title: "This document is no longer available. Anything you type stays in this tab.",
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
      title: "The collaboration connection closed. Changes are kept locally.",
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
        title: "Can't reach the collaboration server. Changes are kept locally.",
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
    title: "Changes are kept locally and will sync when the connection returns.",
  };
}

/**
 * Owns the Y.Doc, WebSocket provider and awareness for one document.
 * A new document id always gets a fresh doc/provider pair; the hook is
 * defensive about React StrictMode mounting effects twice in development.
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
      }
    };

    const handleConnectionError = () => {
      setConnectionError(true);
    };

    const handleClose = (event) => {
      const code = event && typeof event === "object" ? event.code : undefined;
      if (code === 4401 || code === 4403 || code === 4404) {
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
    provider.on("status", handleStatus);
    provider.on("sync", handleSync);
    provider.on("connection-error", handleConnectionError);
    provider.on("connection-close", handleClose);
    provider.on("closed", handleClose);
    provider.awareness.on("change", updateCollaborators);
    provider.awareness.on("update", updateCollaborators);

    setSession({ ydoc, provider, ytext });
    setText(ytext.toString());
    setStatus("connecting");
    setSynced(provider.synced);
    setConnectionError(false);
    setClosedInfo(null);
    updateCollaborators();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;

      ytext.unobserve(handleText);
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
