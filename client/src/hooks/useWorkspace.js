import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { markdownImportTitle, readMarkdownFile } from "../lib/markdownImport";

const emptyTree = { folders: [], documents: [], pinnedIds: [], pinnedFolderIds: [] };

function treeFrom(data) {
  return {
    folders: data.folders ?? [],
    documents: data.documents ?? [],
    pinnedIds: data.pinnedIds ?? [],
    pinnedFolderIds: data.pinnedFolderIds ?? [],
  };
}

/**
 * Loads the shared workspace tree and exposes the mutations the sidebar needs.
 * Every mutation refreshes the tree so all counts and names stay accurate.
 */
export function useWorkspace(enabled) {
  const [tree, setTree] = useState(emptyTree);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api("/tree");
      setTree(treeFrom(data));
      setError(null);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setTree(emptyTree);
      setLoading(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api("/tree")
      .then((data) => {
        if (cancelled) return;
        setTree(treeFrom(data));
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // Push updates arrive whenever folders, documents or permissions change.
  // The 15s poll below remains a fallback for reconnects and older browsers.
  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return undefined;

    let cancelled = false;
    let timer = 0;
    const scheduleRefresh = () => {
      if (timer) return;
      timer = window.setTimeout(async () => {
        timer = 0;
        if (cancelled) return;
        try {
          const data = await api("/tree");
          if (cancelled) return;
          setTree(treeFrom(data));
          setError(null);
        } catch {
          // Keep the current tree; the polling fallback will retry.
        }
      }, 80);
    };

    const handleChange = (event) => {
      try {
        const change = JSON.parse(event.data);
        const removedDocuments = new Set();
        if (change.reason === "document-deleted" && change.documentId) {
          removedDocuments.add(change.documentId);
        }
        if (change.reason === "folder-deleted") {
          for (const documentId of change.documentIds ?? []) {
            removedDocuments.add(documentId);
          }
        }
        if (removedDocuments.size > 0) {
          setTree((current) => ({
            ...current,
            documents: current.documents.filter(
              (document) => !removedDocuments.has(document.id),
            ),
          }));
        }
      } catch {
        // A malformed event still triggers the authoritative refresh below.
      }
      scheduleRefresh();
    };

    const source = new EventSource("/api/workspace/events");
    source.addEventListener("change", handleChange);

    return () => {
      cancelled = true;
      source.close();
      if (timer) window.clearTimeout(timer);
    };
  }, [enabled]);

  // Keep the shared tree fresh while the tab is visible (other people may add docs).
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const data = await api("/tree");
        if (cancelled) return;
        setTree(treeFrom(data));
      } catch {
        // A silent refresh failure should not replace the working tree.
      }
    };
    const interval = window.setInterval(tick, 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  const createDocument = useCallback(
    async (title, folderId = null, options = {}) => {
      const data = await api("/documents", {
        method: "POST",
        body: {
          title,
          folderId,
          ...(typeof options.content === "string" ? { content: options.content } : {}),
          ...(options.visibility ? { visibility: options.visibility } : {}),
          ...(options.userIds?.length ? { userIds: options.userIds } : {}),
        },
      });
      await refresh();
      return data.document;
    },
    [refresh],
  );

  /**
   * Imports Markdown files as new documents, optionally inside a folder.
   * A bad file does not abort the rest; failures are returned for the sidebar.
   */
  const importDocuments = useCallback(
    async (files, folderId = null) => {
      const documents = [];
      const failures = [];

      for (const file of files) {
        try {
          const content = await readMarkdownFile(file);
          const data = await api("/documents", {
            method: "POST",
            body: {
              title: markdownImportTitle(file),
              folderId,
              content,
            },
          });
          documents.push(data.document);
        } catch (error) {
          failures.push({
            name: file?.name ?? "File",
            message: error.message || "Couldn't import that file.",
          });
        }
      }

      if (documents.length > 0) await refresh();
      return { documents, failures };
    },
    [refresh],
  );

  const createFolder = useCallback(
    async (name, parentId = null) => {
      const data = await api("/folders", {
        method: "POST",
        body: { name, parentId },
      });
      await refresh();
      return data.folder;
    },
    [refresh],
  );

  const renameDocument = useCallback(
    async (id, title) => {
      await api(`/documents/${id}`, { method: "PATCH", body: { title } });
      await refresh();
    },
    [refresh],
  );

  const deleteDocument = useCallback(
    async (id) => {
      await api(`/documents/${id}`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const moveDocument = useCallback(
    async (id, folderId) => {
      await api(`/documents/${id}`, { method: "PATCH", body: { folderId } });
      await refresh();
    },
    [refresh],
  );

  const pinDocument = useCallback(
    async (id) => {
      await api(`/documents/${id}/pin`, { method: "POST" });
      await refresh();
    },
    [refresh],
  );

  const unpinDocument = useCallback(
    async (id) => {
      await api(`/documents/${id}/pin`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const pinFolder = useCallback(
    async (id) => {
      await api(`/folders/${id}/pin`, { method: "POST" });
      await refresh();
    },
    [refresh],
  );

  const unpinFolder = useCallback(
    async (id) => {
      await api(`/folders/${id}/pin`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const renameFolder = useCallback(
    async (id, name) => {
      await api(`/folders/${id}`, { method: "PATCH", body: { name } });
      await refresh();
    },
    [refresh],
  );

  const deleteFolder = useCallback(
    async (id) => {
      await api(`/folders/${id}`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const moveFolder = useCallback(
    async (id, parentId) => {
      await api(`/folders/${id}`, { method: "PATCH", body: { parentId } });
      await refresh();
    },
    [refresh],
  );

  return {
    tree,
    loading,
    error,
    refresh,
    createDocument,
    importDocuments,
    createFolder,
    renameDocument,
    deleteDocument,
    moveDocument,
    pinDocument,
    unpinDocument,
    pinFolder,
    unpinFolder,
    renameFolder,
    deleteFolder,
    moveFolder,
  };
}
