import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DocumentTree, {
  PinnedRow,
  buildSidebarTree,
  documentDisplayTitle,
  folderDisplayName,
  getAncestorFolderIds,
  getSubtreeIds,
} from "./DocumentTree.jsx";
import AccessDialog from "./AccessDialog.jsx";
import ManageAccountDialog from "./ManageAccountDialog.jsx";
import SidebarDialogs from "./SidebarDialogs.jsx";
import SidebarMenu from "./SidebarMenu.jsx";
import UserAvatar from "./UserAvatar.jsx";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  FolderPlus,
  Loader,
  LogOut,
  LogoMark,
  Moon,
  Move,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Shield,
  Sun,
  Trash,
  User,
  Users,
  X,
} from "./Icons.jsx";
import { isMarkdownFile } from "../lib/markdownImport";
import { useSearch } from "../hooks/useSearch.js";
import "./sidebar.css";

const EXPANDED_STORAGE_KEY = "margin-sidebar-expanded";
const PINNED_COLLAPSED_STORAGE_KEY = "margin-sidebar-pinned-collapsed";
const MOBILE_QUERY = "(max-width: 900px)";

function formatMemberSince(timestamp) {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    year: "numeric",
  });
}

/** Lowercased search terms in the order the server matched them. */
function searchTerms(query) {
  return String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Splits text at the search terms so matches can be emphasised. Used for both
 * the result title and the snippet, which arrive as plain text from the API.
 */
function highlightSegments(text, terms) {
  const source = String(text ?? "");
  if (terms.length === 0) return [{ text: source, match: false }];

  const lower = source.toLowerCase();
  const segments = [];
  let cursor = 0;

  while (cursor < source.length) {
    let matchIndex = -1;
    let matchedTerm = "";
    for (const term of terms) {
      const index = lower.indexOf(term, cursor);
      if (index !== -1 && (matchIndex === -1 || index < matchIndex)) {
        matchIndex = index;
        matchedTerm = term;
      }
    }
    if (matchIndex === -1) break;

    if (matchIndex > cursor) {
      segments.push({ text: source.slice(cursor, matchIndex), match: false });
    }
    segments.push({
      text: source.slice(matchIndex, matchIndex + matchedTerm.length),
      match: true,
    });
    cursor = matchIndex + matchedTerm.length;
  }

  if (cursor < source.length) segments.push({ text: source.slice(cursor), match: false });
  return segments;
}

function loadExpandedFolders() {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .filter((id) => typeof id === "string" || typeof id === "number")
        .map((id) => String(id)),
    );
  } catch {
    return new Set();
  }
}

function loadPinnedCollapsed() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(PINNED_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function focusSoon(element) {
  if (!element) return;
  const focus = () => {
    if (element.isConnected) element.focus({ preventScroll: true });
  };
  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(focus);
  } else {
    window.setTimeout(focus, 0);
  }
}

function hasDraggedFiles(event) {
  const types = event.dataTransfer?.types;
  return types ? Array.from(types).includes("Files") : false;
}

export default function Sidebar({
  open,
  user,
  isOwner,
  tree,
  activeDocumentId,
  onOpenDocument,
  onGoHome,
  onPinDocument,
  onUnpinDocument,
  onCreateDocument,
  onImportFiles,
  onCreateFolder,
  onRenameDocument,
  onDeleteDocument,
  onMoveDocument,
  onRenameFolder,
  onDeleteFolder,
  onMoveFolder,
  onPinFolder,
  onUnpinFolder,
  onRefreshTree,
  onSignOut,
  onUpdateUser,
  onAccountDeleted,
  onOpenAdmin,
  theme,
  onToggleTheme,
  onClose,
}) {
  const [expandedFolders, setExpandedFolders] = useState(loadExpandedFolders);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(loadPinnedCollapsed);
  const [dialog, setDialog] = useState(null);
  const [accountDialog, setAccountDialog] = useState(null);
  const [rowMenu, setRowMenu] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [folderAccess, setFolderAccess] = useState(null);
  const [documentAccess, setDocumentAccess] = useState(null);
  const [accountMenuAnchor, setAccountMenuAnchor] = useState(null);
  const [draggingDocumentId, setDraggingDocumentId] = useState(null);
  const [draggingFolderId, setDraggingFolderId] = useState(null);
  const [dropFolderId, setDropFolderId] = useState(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [fileDropFolderId, setFileDropFolderId] = useState(null);
  const [importingFiles, setImportingFiles] = useState(false);
  const [importError, setImportError] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");

  const autoExpandedRef = useRef(null);
  const dialogTriggerRef = useRef(null);
  const newDocumentRef = useRef(null);
  const searchInputRef = useRef(null);
  const sidebarRef = useRef(null);
  const accountButtonRef = useRef(null);
  const drawerReturnFocusRef = useRef(null);

  const treeData = useMemo(
    () =>
      buildSidebarTree(
        tree?.folders ?? [],
        tree?.documents ?? [],
        tree?.pinnedIds,
        tree?.pinnedFolderIds,
      ),
    [tree?.folders, tree?.documents, tree?.pinnedIds, tree?.pinnedFolderIds],
  );

  const pinnedIds = useMemo(() => new Set((tree?.pinnedIds ?? []).map(String)), [tree?.pinnedIds]);
  const pinnedFolderIds = useMemo(
    () => new Set((tree?.pinnedFolderIds ?? []).map(String)),
    [tree?.pinnedFolderIds],
  );

  // Folders first, then documents, each in the order it was pinned — the same
  // order the tree itself uses for root folders and root documents.
  const pinnedItems = useMemo(
    () => [
      ...treeData.pinnedFolders.map((folder) => ({ kind: "folder", item: folder })),
      ...treeData.pinnedDocuments.map((document) => ({ kind: "document", item: document })),
    ],
    [treeData.pinnedFolders, treeData.pinnedDocuments],
  );

  const username = user?.username ?? "Signed in";
  const initial = String(user?.username ?? "?").trim().charAt(0).toUpperCase() || "?";
  const isDark = theme === "dark";
  const themeLabel = isDark ? "Switch to light theme" : "Switch to dark theme";
  const documentCount = treeData.documentCount;

  const fileDropFolder = fileDropFolderId
    ? treeData.foldersById.get(String(fileDropFolderId))
    : null;
  const fileDropFolderName = fileDropFolder ? folderDisplayName(fileDropFolder) : null;

  const terms = searchTerms(searchQuery);
  const isSearching = terms.length > 0;
  const search = useSearch({ query: searchQuery, tree });

  const folderPathLabel = useCallback(
    (folderId) => {
      const ids = getAncestorFolderIds(folderId, treeData.parentById);
      if (ids.length === 0) return "Documents";
      return ids
        .map((id) => folderDisplayName(treeData.foldersById.get(id)))
        .reverse()
        .join(" / ");
    },
    [treeData],
  );

  const renderHighlighted = (text) =>
    highlightSegments(text, terms).map((segment, index) =>
      segment.match ? (
        <mark key={index}>{segment.text}</mark>
      ) : (
        <span key={index}>{segment.text}</span>
      ),
    );

  useEffect(() => {
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify([...expandedFolders]));
    } catch {
      // Storage can be unavailable in private mode; expansion still works for this session.
    }
  }, [expandedFolders]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PINNED_COLLAPSED_STORAGE_KEY, String(pinnedCollapsed));
    } catch {
      // Storage can be unavailable in private mode; the toggle still works for this session.
    }
  }, [pinnedCollapsed]);

  // Reveal the active document by opening its folder and every ancestor.
  useEffect(() => {
    if (activeDocumentId == null) {
      autoExpandedRef.current = null;
      return;
    }

    const activeDocument = (tree?.documents ?? []).find(
      (document) => String(document.id) === String(activeDocumentId),
    );
    if (!activeDocument) {
      autoExpandedRef.current = null;
      return;
    }

    const key = `${String(activeDocumentId)}:${activeDocument.folderId ?? ""}`;
    if (autoExpandedRef.current === key) return;
    autoExpandedRef.current = key;

    const ids = getAncestorFolderIds(activeDocument.folderId, treeData.parentById);
    if (ids.length === 0) return;

    setExpandedFolders((current) => {
      const next = new Set(current);
      let changed = false;
      for (const id of ids) {
        if (next.has(id)) continue;
        next.add(id);
        changed = true;
      }
      return changed ? next : current;
    });
  }, [activeDocumentId, tree?.documents, treeData.parentById]);

  useEffect(() => {
    if (!open) {
      setRowMenu(null);
      setContextMenu(null);
      setAccountMenuAnchor(null);
    }
  }, [open]);

  // Escape closes the mobile drawer when nothing layered above it is open.
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (dialog || accountDialog || rowMenu || contextMenu || accountMenuAnchor) return;
      if (window.matchMedia(MOBILE_QUERY).matches) {
        event.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, dialog, accountDialog, rowMenu, contextMenu, accountMenuAnchor]);

  // "/" opens the search field unless a text field or the editor already has focus.
  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      if (active?.matches("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  // On phones the sidebar is a modal drawer: move focus into it, keep the page
  // behind it inert, and return focus to the trigger when it closes.
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const media = window.matchMedia(MOBILE_QUERY);
    const main = document.querySelector(".app-main");

    const setBackgroundInert = (inert) => {
      if (!main) return;
      if (inert) main.setAttribute("inert", "");
      else main.removeAttribute("inert");
    };

    if (!media.matches) {
      setBackgroundInert(false);
      return undefined;
    }

    if (!open) {
      setBackgroundInert(false);
      const target = drawerReturnFocusRef.current;
      drawerReturnFocusRef.current = null;
      if (target?.isConnected) focusSoon(target);
      return undefined;
    }

    drawerReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBackgroundInert(true);
    const focusTarget = sidebarRef.current?.querySelector("[data-drawer-focus]");
    focusSoon(focusTarget ?? sidebarRef.current);

    const onChange = () => {
      if (media.matches) return;
      setBackgroundInert(false);
      const target = drawerReturnFocusRef.current;
      drawerReturnFocusRef.current = null;
      if (target?.isConnected) focusSoon(target);
    };
    media.addEventListener("change", onChange);

    return () => {
      media.removeEventListener("change", onChange);
      setBackgroundInert(false);
    };
  }, [open]);

  // Keep Tab inside the open drawer while it covers the page.
  useEffect(() => {
    if (!open) return undefined;
    const handleTab = (event) => {
      if (event.key !== "Tab") return;
      if (!window.matchMedia(MOBILE_QUERY).matches) return;
      if (dialog || accountDialog || rowMenu || contextMenu || accountMenuAnchor) return;
      const root = sidebarRef.current;
      if (!root) return;

      const focusable = Array.from(
        root.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0 && !element.closest("[inert]"));
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (!root.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleTab, true);
    return () => document.removeEventListener("keydown", handleTab, true);
  }, [open, dialog, accountDialog, rowMenu, contextMenu, accountMenuAnchor]);

  const expandFolders = useCallback((ids) => {
    if (!ids || ids.length === 0) return;
    setExpandedFolders((current) => {
      const next = new Set(current);
      let changed = false;
      for (const id of ids) {
        const key = String(id);
        if (next.has(key)) continue;
        next.add(key);
        changed = true;
      }
      return changed ? next : current;
    });
  }, []);

  const toggleFolder = useCallback((folderId) => {
    const key = String(folderId);
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const openDialog = useCallback((next, trigger) => {
    const activeElement =
      trigger ??
      (typeof document !== "undefined" &&
      document.activeElement &&
      typeof document.activeElement.focus === "function"
        ? document.activeElement
        : null);
    dialogTriggerRef.current = activeElement;
    setRowMenu(null);
    setContextMenu(null);
    setAccountMenuAnchor(null);
    setDialog(next);
  }, []);

  const closeDialog = useCallback(() => {
    const trigger = dialogTriggerRef.current;
    dialogTriggerRef.current = null;
    setDialog(null);
    const target =
      trigger && trigger.isConnected ? trigger : newDocumentRef.current ?? null;
    focusSoon(target);
  }, []);

  const openAccountDialog = useCallback(() => {
    dialogTriggerRef.current = accountButtonRef.current;
    setRowMenu(null);
    setContextMenu(null);
    setAccountMenuAnchor(null);
    setAccountDialog("manage");
  }, []);

  const closeAccountDialog = useCallback(() => {
    const trigger = dialogTriggerRef.current;
    dialogTriggerRef.current = null;
    setAccountDialog(null);
    focusSoon(
      trigger && trigger.isConnected
        ? trigger
        : accountButtonRef.current ?? null,
    );
  }, []);

  const handleCreateDocument = useCallback(
    async (title, folderId, options) => {
      const document = await onCreateDocument(title, folderId ?? null, options);
      if (folderId != null) {
        expandFolders(getAncestorFolderIds(folderId, treeData.parentById));
      }
      return document;
    },
    [onCreateDocument, expandFolders, treeData.parentById],
  );

  const handleCreateFolder = useCallback(
    async (name, parentId) => {
      const folder = await onCreateFolder(name, parentId ?? null);
      if (parentId != null) {
        expandFolders(getAncestorFolderIds(parentId, treeData.parentById));
      }
      return folder;
    },
    [onCreateFolder, expandFolders, treeData.parentById],
  );

  const handleMoveDocument = useCallback(
    async (id, folderId) => {
      await onMoveDocument(id, folderId ?? null);
      if (folderId != null) {
        expandFolders(getAncestorFolderIds(folderId, treeData.parentById));
      }
    },
    [onMoveDocument, expandFolders, treeData.parentById],
  );

  const handleMoveFolder = useCallback(
    async (id, parentId) => {
      await onMoveFolder(id, parentId ?? null);
      if (parentId != null) {
        expandFolders(getAncestorFolderIds(parentId, treeData.parentById));
      }
    },
    [onMoveFolder, expandFolders, treeData.parentById],
  );

  const dropTargetFolderId = useCallback((event) => {
    const target = event.target instanceof Element ? event.target : null;
    const folderRow = target?.closest("[data-create-folder-id]");
    if (folderRow) return folderRow.getAttribute("data-create-folder-id") || null;
    const documentRow = target?.closest("[data-document-id]");
    if (documentRow) return documentRow.getAttribute("data-parent-folder-id") || null;
    return null;
  }, []);

  // A folder dropped inside itself or one of its own subfolders would take the
  // subtree with it, so those rows are never offered as a target.
  const draggingFolderSubtree = useMemo(
    () => (draggingFolderId ? getSubtreeIds(tree?.folders ?? [], draggingFolderId) : null),
    [draggingFolderId, tree?.folders],
  );

  const isBlockedFolderDrop = useCallback(
    (folderId) =>
      Boolean(draggingFolderSubtree) &&
      folderId != null &&
      draggingFolderSubtree.has(String(folderId)),
    [draggingFolderSubtree],
  );

  const handleDocumentDragStart = useCallback((event, document) => {
    const id = String(document.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-margin-document", id);
    event.dataTransfer.setData("text/plain", documentDisplayTitle(document));
    setDraggingDocumentId(id);
    setDraggingFolderId(null);
    setDropFolderId(null);
    setRowMenu(null);
    setContextMenu(null);
  }, []);

  const handleFolderDragStart = useCallback((event, folder) => {
    const id = String(folder.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-margin-folder", id);
    event.dataTransfer.setData("text/plain", folderDisplayName(folder));
    setDraggingFolderId(id);
    setDraggingDocumentId(null);
    setDropFolderId(null);
    setRowMenu(null);
    setContextMenu(null);
  }, []);

  const clearDrag = useCallback(() => {
    setDraggingDocumentId(null);
    setDraggingFolderId(null);
    setDropFolderId(null);
  }, []);

  const handleTreeDragOver = useCallback(
    (event) => {
      if (!draggingDocumentId && !draggingFolderId) return;
      const targetFolderId = dropTargetFolderId(event);
      // Declining to prevent the default is what tells the browser the drop is refused.
      if (isBlockedFolderDrop(targetFolderId)) {
        setDropFolderId(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropFolderId(targetFolderId ?? "root");
    },
    [draggingDocumentId, draggingFolderId, dropTargetFolderId, isBlockedFolderDrop],
  );

  const handleTreeDragLeave = useCallback((event) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setDropFolderId(null);
  }, []);

  const handleTreeDrop = useCallback(
    (event) => {
      if (!draggingDocumentId && !draggingFolderId) return;
      const targetFolderId = dropTargetFolderId(event);
      if (isBlockedFolderDrop(targetFolderId)) {
        clearDrag();
        return;
      }
      event.preventDefault();

      if (draggingFolderId) {
        const folder = (tree?.folders ?? []).find(
          (item) => String(item.id) === String(draggingFolderId),
        );
        clearDrag();
        if (!folder || (folder.parentId ?? null) === targetFolderId) return;
        void handleMoveFolder(folder.id, targetFolderId).catch(() => {});
        return;
      }

      const document = (tree?.documents ?? []).find(
        (item) => String(item.id) === String(draggingDocumentId),
      );
      clearDrag();
      if (!document || (document.folderId ?? null) === targetFolderId) return;
      void handleMoveDocument(document.id, targetFolderId).catch(() => {});
    },
    [
      draggingDocumentId,
      draggingFolderId,
      dropTargetFolderId,
      isBlockedFolderDrop,
      clearDrag,
      tree?.folders,
      tree?.documents,
      handleMoveFolder,
      handleMoveDocument,
    ],
  );

  // Files dragged from the desktop are imported instead of moved. The whole
  // sidebar is a drop target; dropping on a folder imports into that folder.
  const handleFileDragOver = useCallback(
    (event) => {
      if (draggingDocumentId || !hasDraggedFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setFileDragActive(true);
      setFileDropFolderId(dropTargetFolderId(event));
      setImportError(null);
    },
    [draggingDocumentId, dropTargetFolderId],
  );

  const handleFileDragLeave = useCallback(
    (event) => {
      if (!fileDragActive) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const { clientX, clientY } = event;
      const inside =
        clientX > rect.left &&
        clientX < rect.right &&
        clientY > rect.top &&
        clientY < rect.bottom;
      if (inside) return;
      setFileDragActive(false);
      setFileDropFolderId(null);
    },
    [fileDragActive],
  );

  const handleFileDrop = useCallback(
    (event) => {
      if (draggingDocumentId) return;
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) return;

      event.preventDefault();
      event.stopPropagation();
      const targetFolderId = dropTargetFolderId(event);
      const markdownFiles = Array.from(files).filter(isMarkdownFile);
      setFileDragActive(false);
      setFileDropFolderId(null);
      setImportError(null);

      if (markdownFiles.length === 0) {
        setImportError("Only Markdown (.md) files can be imported.");
        return;
      }
      if (importingFiles) {
        setImportError("Wait for the current import to finish.");
        return;
      }
      if (typeof onImportFiles !== "function") return;

      setImportingFiles(true);
      void onImportFiles(markdownFiles, targetFolderId)
        .then((result) => {
          if (targetFolderId != null) {
            expandFolders(
              getAncestorFolderIds(targetFolderId, treeData.parentById),
            );
          }
          const failures = result?.failures ?? [];
          if (failures.length > 0) {
            const first = failures[0];
            setImportError(
              failures.length === 1
                ? `${first.name}: ${first.message}`
                : `${failures.length} files couldn't be imported. ${first.name}: ${first.message}`,
            );
          }
        })
        .catch((error) =>
          setImportError(error?.message || "Couldn't import that file."),
        )
        .finally(() => setImportingFiles(false));
    },
    [
      draggingDocumentId,
      importingFiles,
      dropTargetFolderId,
      onImportFiles,
      expandFolders,
      treeData.parentById,
    ],
  );

  const handleOpenRowMenu = useCallback((event, payload) => {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const key = `${payload.kind}:${String(payload.item.id)}`;
    setAccountMenuAnchor(null);
    setRowMenu((current) => {
      if (current?.key === key) return null;
      return { ...payload, key, trigger };
    });
  }, []);

  const closeRowMenu = useCallback(() => setRowMenu(null), []);

  const handleContextMenu = useCallback(
    (event) => {
      event.preventDefault();
      event.stopPropagation();

      const target = event.target instanceof Element ? event.target : null;
      const documentRow = target?.closest("[data-document-id]");
      if (documentRow) {
        const id = documentRow.getAttribute("data-document-id");
        const document = (tree?.documents ?? []).find(
          (item) => String(item.id) === id,
        );
        if (document) {
          setRowMenu(null);
          setAccountMenuAnchor(null);
          setContextMenu({
            kind: "document",
            item: document,
            x: event.clientX,
            y: event.clientY,
            trigger: documentRow,
          });
          return;
        }
      }

      const folderRow = target?.closest("[data-create-folder-id]");
      const folderId = folderRow?.getAttribute("data-create-folder-id") || null;
      const folder = folderId ? treeData.foldersById.get(folderId) : null;

      setRowMenu(null);
      setAccountMenuAnchor(null);
      setContextMenu({
        kind: folder ? "folder" : "create",
        item: folder ?? null,
        x: event.clientX,
        y: event.clientY,
        folderId: folder ? String(folder.id) : null,
        folderName: folder ? folderDisplayName(folder) : null,
        trigger: folderRow ?? sidebarRef.current,
      });
    },
    [tree?.documents, treeData.foldersById],
  );

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const buildDocumentMenuItems = useCallback(
    (item, trigger) => {
      const title = documentDisplayTitle(item);
      const canManage = item.canManage !== false;
      const owned =
        user?.id != null && String(item.createdBy) === String(user.id);
      const pinned = pinnedIds.has(String(item.id));
      const items = [];

      if (canManage) {
        items.push({
          key: "document-access",
          label: "Access…",
          icon: Users,
          onSelect: () => setDocumentAccess(item),
        });
      }

      items.push({
        key: "rename",
        label: "Rename",
        icon: Pencil,
        onSelect: () =>
          openDialog(
            {
              type: "rename-document",
              id: item.id,
              name: title,
            },
            trigger,
          ),
      });

      if (owned) {
        items.push({
          key: "move",
          label: "Move to…",
          icon: Move,
          onSelect: () =>
            openDialog(
              {
                type: "move-document",
                id: item.id,
                name: title,
                folderId: item.folderId ?? null,
              },
              trigger,
            ),
        });
      }

      // Pinning is this account's own bookmark, so it is offered to anyone who
      // can open the document rather than only to its owner.
      items.push({
        key: pinned ? "document-unpin" : "document-pin",
        label: pinned ? "Unpin" : "Pin",
        icon: pinned ? PinOff : Pin,
        onSelect: () => {
          if (pinned) {
            void onUnpinDocument(item.id).catch(() => {});
          } else {
            void onPinDocument(item.id).catch(() => {});
          }
        },
      });

      if (canManage) {
        items.push(
          { key: "delete-separator", separator: true },
          {
            key: "delete",
            label: "Delete",
            icon: Trash,
            danger: true,
            onSelect: () =>
              openDialog(
                { type: "delete-document", id: item.id, name: title },
                trigger,
              ),
          },
        );
      }

      return items;
    },
    [openDialog, user?.id, pinnedIds, onPinDocument, onUnpinDocument],
  );

  const buildFolderMenuItems = useCallback(
    (item, trigger) => {
      const name = folderDisplayName(item);
      const canManage = item.canManage !== false;
      const pinned = pinnedFolderIds.has(String(item.id));
      const items = [
        {
          key: "new-document",
          label: "New document here",
          icon: FilePlus,
          onSelect: () =>
            openDialog(
              {
                type: "create-document",
                folderId: item.id,
                folderName: name,
              },
              trigger,
            ),
        },
        {
          key: "new-folder",
          label: "New folder here",
          icon: FolderPlus,
          onSelect: () =>
            openDialog(
              {
                type: "create-folder",
                parentId: item.id,
                folderName: name,
              },
              trigger,
            ),
        },
      ];

      if (canManage) {
        items.push(
          { key: "folder-access-separator", separator: true },
          {
            key: "folder-access",
            label: "Access…",
            icon: Users,
            onSelect: () => setFolderAccess(item),
          },
          {
            key: "rename",
            label: "Rename",
            icon: Pencil,
            onSelect: () =>
              openDialog(
                {
                  type: "rename-folder",
                  id: item.id,
                  name,
                },
                trigger,
              ),
          },
          {
            key: "move",
            label: "Move to…",
            icon: Move,
            onSelect: () =>
              openDialog(
                {
                  type: "move-folder",
                  id: item.id,
                  name,
                  parentId: item.parentId ?? null,
                },
                trigger,
              ),
          },
        );
      }

      // Pinning is this account's own bookmark, so it is offered to anyone who
      // can open the folder rather than only to its owner.
      items.push({
        key: pinned ? "folder-unpin" : "folder-pin",
        label: pinned ? "Unpin" : "Pin",
        icon: pinned ? PinOff : Pin,
        onSelect: () => {
          if (pinned) {
            void onUnpinFolder(item.id).catch(() => {});
          } else {
            void onPinFolder(item.id).catch(() => {});
          }
        },
      });

      if (canManage) {
        items.push(
          { key: "delete-separator", separator: true },
          {
            key: "delete",
            label: "Delete folder",
            icon: Trash,
            danger: true,
            onSelect: () =>
              openDialog(
                { type: "delete-folder", id: item.id, name },
                trigger,
              ),
          },
        );
      }

      return items;
    },
    [openDialog, pinnedFolderIds, onPinFolder, onUnpinFolder],
  );

  const contextMenuItems = useMemo(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === "document" && contextMenu.item) {
      return buildDocumentMenuItems(contextMenu.item, contextMenu.trigger);
    }
    if (contextMenu.kind === "folder" && contextMenu.item) {
      return buildFolderMenuItems(contextMenu.item, contextMenu.trigger);
    }

    const folderId = contextMenu.folderId;
    const folderName = contextMenu.folderName;
    const suffix = folderId ? " here" : "";
    return [
      {
        key: "context-new-document",
        label: `New document${suffix}`,
        icon: FilePlus,
        onSelect: () =>
          openDialog(
            {
              type: "create-document",
              folderId,
              folderName,
            },
            contextMenu.trigger,
          ),
      },
      {
        key: "context-new-folder",
        label: `New folder${suffix}`,
        icon: FolderPlus,
        onSelect: () =>
          openDialog(
            {
              type: "create-folder",
              parentId: folderId,
              folderName,
            },
            contextMenu.trigger,
          ),
      },
    ];
  }, [
    contextMenu,
    openDialog,
    buildDocumentMenuItems,
    buildFolderMenuItems,
  ]);

  const rowMenuItems = useMemo(() => {
    if (!rowMenu) return [];
    return rowMenu.kind === "document"
      ? buildDocumentMenuItems(rowMenu.item, rowMenu.trigger)
      : buildFolderMenuItems(rowMenu.item, rowMenu.trigger);
  }, [rowMenu, buildDocumentMenuItems, buildFolderMenuItems]);

  const toggleAccountMenu = useCallback((event) => {
    const trigger = event.currentTarget;
    setRowMenu(null);
    setAccountMenuAnchor((current) => (current ? null : trigger));
  }, []);

  const closeAccountMenu = useCallback(() => setAccountMenuAnchor(null), []);

  const accountMenuItems = useMemo(() => {
    const ThemeIcon = isDark ? Moon : Sun;
    return [
      {
        key: "manage-account",
        label: "Manage account",
        icon: User,
        onSelect: () => openAccountDialog(),
      },
      { key: "workspace-separator", separator: true },
      ...(user?.isAdmin
        ? [
            {
              key: "admin",
              label: "Admin settings",
              icon: Settings,
              onSelect: () => {
                Promise.resolve(onOpenAdmin?.()).catch(() => {});
              },
            },
            { key: "admin-separator", separator: true },
          ]
        : []),
      {
        key: "theme",
        label: themeLabel,
        icon: ThemeIcon,
        onSelect: () => {
          onToggleTheme?.();
          focusSoon(accountMenuAnchor);
        },
      },
      { key: "sign-out-separator", separator: true },
      {
        key: "sign-out",
        label: "Sign out",
        icon: LogOut,
        onSelect: () => {
          Promise.resolve(onSignOut?.()).catch(() => {});
        },
      },
    ];
  }, [
    isDark,
    themeLabel,
    onToggleTheme,
    onSignOut,
    onOpenAdmin,
    user?.isAdmin,
    openAccountDialog,
    accountMenuAnchor,
  ]);

  const accountMenuHeader = useMemo(() => {
    if (!user) return null;
    const memberSince = formatMemberSince(user.createdAt);
    return (
      <div className="sidebar-menu-account">
        <UserAvatar user={user} size="sm" initials={initial} />
        <span className="sidebar-menu-account-text">
          <span className="sidebar-menu-account-name truncate">{username}</span>
          <span className="sidebar-menu-account-meta">
            {user.isAdmin ? (
              <span className="sidebar-menu-account-role">
                <Shield size={10} aria-hidden="true" />
                Admin
              </span>
            ) : (
              <span>Member</span>
            )}
            {memberSince ? <span>Joined {memberSince}</span> : null}
          </span>
        </span>
      </div>
    );
  }, [user, username, initial]);

  const rowMenuLabel = rowMenu?.kind === "folder" ? "Folder actions" : "Document actions";
  const dialogKey = dialog
    ? `${dialog.type}:${dialog.id ?? dialog.folderId ?? dialog.parentId ?? "root"}`
    : "closed";

  return (
    <>
      <div
        className="sidebar-scrim"
        data-open={open ? "true" : "false"}
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        ref={sidebarRef}
        className="sidebar"
        data-open={open ? "true" : "false"}
        data-file-drop={fileDragActive ? "true" : "false"}
        inert={!open}
        aria-label="Workspace"
        onContextMenu={handleContextMenu}
        onDragOver={handleFileDragOver}
        onDragLeave={handleFileDragLeave}
        onDrop={handleFileDrop}
      >
        {fileDragActive ? (
          <div className="sidebar-import-overlay" aria-hidden="true">
            <div className="sidebar-import-card">
              <FileText size={24} />
              <span className="sidebar-import-title">Drop to import Markdown</span>
              <span className="sidebar-import-target">
                {fileDropFolderName ? `into ${fileDropFolderName}` : "into Documents"}
              </span>
            </div>
          </div>
        ) : null}
        <header className="sidebar-header">
          <button
            type="button"
            className="sidebar-brand"
            onClick={onGoHome}
            title="Go to the welcome screen"
          >
            <LogoMark size={30} />
            <span className="sidebar-wordmark">Margin</span>
          </button>
          <button
            type="button"
            className="icon-btn sidebar-close-desktop"
            onClick={onClose}
            aria-label="Close sidebar"
            title="Close sidebar"
          >
            <PanelLeft size={18} />
          </button>
          <button
            type="button"
            className="icon-btn sidebar-close-mobile"
            onClick={onClose}
            aria-label="Close sidebar"
            title="Close sidebar"
            data-drawer-focus
          >
            <X size={18} />
          </button>
        </header>

        <button
          ref={newDocumentRef}
          type="button"
          className="sidebar-new-document"
          onClick={(event) =>
            openDialog(
              { type: "create-document", folderId: null, folderName: null },
              event.currentTarget,
            )
          }
        >
          <Plus size={16} aria-hidden="true" />
          New document
        </button>

        <form className="sidebar-search" role="search" onSubmit={(event) => event.preventDefault()}>
          <Search size={15} className="sidebar-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            id="sidebar-search-input"
            className="sidebar-search-input"
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || searchQuery.length === 0) return;
              event.preventDefault();
              event.stopPropagation();
              setSearchQuery("");
            }}
            placeholder="Search all documents"
            aria-label="Search all documents"
            autoComplete="off"
            spellCheck="false"
          />
          {searchQuery.length > 0 ? (
            <button
              type="button"
              className="icon-btn sm sidebar-search-clear"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={13} />
            </button>
          ) : null}
        </form>

        <div className="sidebar-main">
          {pinnedItems.length > 0 && !isSearching ? (
            <div className="sidebar-pinned">
              <div className="sidebar-section-head">
                <h2 className="sidebar-section-title">
                  <button
                    type="button"
                    className="sidebar-section-toggle"
                    onClick={() => setPinnedCollapsed((current) => !current)}
                    aria-expanded={!pinnedCollapsed}
                    aria-controls="sidebar-pinned-list"
                    title={pinnedCollapsed ? "Show pinned items" : "Hide pinned items"}
                  >
                    <span className="tree-chevron" aria-hidden="true">
                      {pinnedCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    </span>
                    Pinned
                  </button>
                </h2>
              </div>
              {pinnedCollapsed ? null : (
                <ul className="tree-list sidebar-pinned-list" id="sidebar-pinned-list">
                  {pinnedItems.map(({ kind, item }) => (
                    <PinnedRow
                      key={`pinned-${kind}-${item.id}`}
                      item={item}
                      kind={kind}
                      currentUserId={user?.id}
                      menuOpenKey={rowMenu?.key ?? null}
                      expanded={expandedFolders.has(String(item.id))}
                      dragging={
                        (kind === "folder" ? draggingFolderId : draggingDocumentId) ===
                        String(item.id)
                      }
                      onActivate={
                        kind === "folder"
                          ? () => toggleFolder(item.id)
                          : () => onOpenDocument(item.id)
                      }
                      onOpenRowMenu={handleOpenRowMenu}
                    />
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className="sidebar-section-head">
            <h2 id="sidebar-documents-heading" className="sidebar-section-title">
              {isSearching ? "Search results" : "Documents"}
            </h2>
            <div className="sidebar-section-actions">
              <button
                type="button"
                className="icon-btn sm"
                onClick={(event) =>
                  openDialog(
                    { type: "create-folder", parentId: null, folderName: null },
                    event.currentTarget,
                  )
                }
                aria-label="New folder"
                title="New folder"
              >
                <FolderPlus size={16} />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                onClick={(event) =>
                  openDialog(
                    { type: "create-document", folderId: null, folderName: null },
                    event.currentTarget,
                  )
                }
                aria-label="New document"
                title="New document"
              >
                <FilePlus size={16} />
              </button>
            </div>
          </div>

          {importingFiles || importError ? (
            <div className="sidebar-import-state">
              {importingFiles ? (
                <div className="sidebar-import-status" role="status">
                  <Loader size={13} className="sidebar-spin" aria-hidden="true" />
                  Importing Markdown…
                </div>
              ) : null}
              {importError ? (
                <div className="sidebar-import-error" role="alert">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span className="sidebar-import-message">{importError}</span>
                  <button
                    type="button"
                    className="icon-btn sm sidebar-import-dismiss"
                    onClick={() => setImportError(null)}
                    aria-label="Dismiss import message"
                    title="Dismiss"
                  >
                    <X size={13} />
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <nav
            className={`sidebar-nav${
              ((draggingDocumentId || draggingFolderId) && dropFolderId === "root") ||
              (fileDragActive && fileDropFolderId == null)
                ? " is-root-drop-target"
                : ""
            }`}
            aria-labelledby="sidebar-documents-heading"
            onDragOver={handleTreeDragOver}
            onDragLeave={handleTreeDragLeave}
            onDrop={handleTreeDrop}
          >
            {isSearching ? (
              <div className="sidebar-search-results">
                <p className="sidebar-search-status" role="status">
                  {search.loading
                    ? "Searching…"
                    : `${search.results.length} ${search.results.length === 1 ? "result" : "results"}`}
                </p>

                {search.error ? (
                  <div className="sidebar-search-error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span className="sidebar-search-message">{search.error}</span>
                  </div>
                ) : null}

                {!search.loading && !search.error && search.results.length === 0 ? (
                  <p className="sidebar-search-empty">
                    Nothing matches “{searchQuery.trim()}”.
                  </p>
                ) : null}

                {!search.loading && !search.error && search.results.length > 0 ? (
                  <ul className="search-results">
                    {search.results.map((result) => (
                      <li
                        key={result.id}
                        className={`search-result${
                          result.id === activeDocumentId ? " is-active" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="search-result-main"
                          onClick={() => onOpenDocument(result.id)}
                        >
                          <span className="search-result-title">
                            {renderHighlighted(result.title || "Untitled document")}
                          </span>
                          <span className="search-result-path">
                            {folderPathLabel(result.folderId)}
                          </span>
                          {result.snippet ? (
                            <span className="search-result-snippet">
                              {renderHighlighted(result.snippet)}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <DocumentTree
                treeData={treeData}
                activeDocumentId={activeDocumentId}
                currentUserId={user?.id}
                expandedFolders={expandedFolders}
                menuOpenKey={rowMenu?.key ?? null}
                dropFolderId={
                  draggingDocumentId || draggingFolderId ? dropFolderId : fileDropFolderId
                }
                draggingDocumentId={draggingDocumentId}
                draggingFolderId={draggingFolderId}
                onToggleFolder={toggleFolder}
                onOpenDocument={onOpenDocument}
                onOpenRowMenu={handleOpenRowMenu}
                onDocumentDragStart={handleDocumentDragStart}
                onDocumentDragEnd={clearDrag}
                onFolderDragStart={handleFolderDragStart}
                onFolderDragEnd={clearDrag}
                onRequestCreateDocument={(event) =>
                  openDialog(
                    { type: "create-document", folderId: null, folderName: null },
                    event?.currentTarget,
                  )
                }
              />
            )}
          </nav>
        </div>

        <footer className="sidebar-footer">
          <div className="sidebar-account-row">
            <button
              ref={accountButtonRef}
              type="button"
              className="sidebar-account"
              onClick={toggleAccountMenu}
              aria-haspopup="menu"
              aria-expanded={Boolean(accountMenuAnchor)}
              aria-label={`Account menu for ${username}`}
            >
              <UserAvatar user={user} initials={initial} />
              <span className="sidebar-account-text">
                <span className="sidebar-username truncate">{username}</span>
                <span className="sidebar-account-meta">
                  {user?.isAdmin ? (
                    <span className="sidebar-admin-badge">
                      <Shield size={10} aria-hidden="true" />
                      Admin
                    </span>
                  ) : null}
                  {documentCount} {documentCount === 1 ? "document" : "documents"}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="icon-btn sidebar-theme-toggle"
              onClick={onToggleTheme}
              aria-label={themeLabel}
              title={themeLabel}
            >
              {isDark ? (
                <Moon size={17} data-theme-icon="moon" />
              ) : (
                <Sun size={17} data-theme-icon="sun" />
              )}
            </button>
          </div>
        </footer>
      </aside>

      {rowMenu ? (
        <SidebarMenu
          key={rowMenu.key}
          anchorEl={rowMenu.trigger}
          label={rowMenuLabel}
          items={rowMenuItems}
          onClose={closeRowMenu}
        />
      ) : null}

      {contextMenu ? (
        <SidebarMenu
          key={`context:${contextMenu.x}:${contextMenu.y}`}
          anchorPoint={contextMenu}
          label={
            contextMenu.kind === "document"
              ? "Document actions"
              : contextMenu.kind === "folder"
                ? "Folder actions"
                : "Create"
          }
          items={contextMenuItems}
          onClose={closeContextMenu}
        />
      ) : null}

      {accountMenuAnchor ? (
        <SidebarMenu
          anchorEl={accountMenuAnchor}
          label="Account actions"
          header={accountMenuHeader}
          items={accountMenuItems}
          onClose={closeAccountMenu}
        />
      ) : null}

      {accountDialog ? (
        <ManageAccountDialog
          key={accountDialog}
          user={user}
          isOwner={isOwner}
          onClose={closeAccountDialog}
          onUpdatedUser={onUpdateUser}
          onAccountDeleted={onAccountDeleted}
        />
      ) : null}

      {dialog ? (
        <SidebarDialogs
          key={dialogKey}
          dialog={dialog}
          folders={tree?.folders ?? []}
          currentUser={user}
          onCancel={closeDialog}
          onCreateDocument={handleCreateDocument}
          onCreateFolder={handleCreateFolder}
          onRenameDocument={onRenameDocument}
          onRenameFolder={onRenameFolder}
          onDeleteDocument={onDeleteDocument}
          onDeleteFolder={onDeleteFolder}
          onMoveDocument={handleMoveDocument}
          onMoveFolder={handleMoveFolder}
        />
      ) : null}

      {folderAccess ? (
        <AccessDialog
          kind="folder"
          resource={folderAccess}
          onClose={() => setFolderAccess(null)}
          onSaved={onRefreshTree}
        />
      ) : null}

      {documentAccess ? (
        <AccessDialog
          kind="document"
          resource={documentAccess}
          onClose={() => setDocumentAccess(null)}
          onSaved={onRefreshTree}
        />
      ) : null}
    </>
  );
}
