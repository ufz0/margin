import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./context/AuthContext.jsx";
import { useWorkspace } from "./hooks/useWorkspace.js";
import AuthPage from "./pages/AuthPage.jsx";
import AdminSettings from "./pages/AdminSettings.jsx";
import PasswordSetupPage from "./pages/PasswordSetupPage.jsx";
import Sidebar from "./components/Sidebar.jsx";
import EmptyState from "./components/EmptyState.jsx";
import EditorPane from "./editor/EditorPane.jsx";
import PublicDocumentPage, { publicDocumentId } from "./pages/PublicDocumentPage.jsx";
import { clearAllOfflineRecords } from "./editor/offlineStorage.js";
import { LogoMark } from "./components/Icons.jsx";

const MOBILE_BREAKPOINT = "(max-width: 900px)";

function docIdFromHash() {
  const match = window.location.hash.match(/^#\/doc\/([0-9a-f-]+)/i);
  return match ? match[1] : null;
}

function initialTheme() {
  const stored = localStorage.getItem("margin-theme");
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const {
    user,
    isOwner,
    loading: authLoading,
    busy,
    error,
    login,
    register,
    logout,
    updateUser,
    clearError,
    authConfig,
  } = useAuth();
  const [theme, setTheme] = useState(initialTheme);
  const [adminOpen, setAdminOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (localStorage.getItem("margin-sidebar") === "closed") return false;
    // On phones the drawer should open only on request; on desktop it is part of the shell.
    return !window.matchMedia(MOBILE_BREAKPOINT).matches;
  });
  const [activeId, setActiveId] = useState(docIdFromHash);
  const autoOpened = useRef(false);
  const publicId = publicDocumentId();

  // Accounts created by an administrator stay on a temporary password until
  // they set their own; the workspace stays closed for them.
  const pendingPassword = Boolean(user?.mustChangePassword);

  const workspace = useWorkspace(Boolean(user) && !publicId && !pendingPassword);
  const { tree, loading: treeLoading } = workspace;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("margin-theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#262624" : "#faf9f5");
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  const openDocument = useCallback((id, { replace = false } = {}) => {
    if (!id) return;
    setActiveId(id);
    localStorage.setItem("margin-last-doc", id);
    const hash = `#/doc/${id}`;
    if (window.location.hash !== hash) {
      if (replace) window.history.replaceState(null, "", hash);
      else window.history.pushState(null, "", hash);
    }
    if (window.matchMedia(MOBILE_BREAKPOINT).matches) setSidebarOpen(false);
  }, []);

  useEffect(() => {
    const onNavigate = () => {
      const id = docIdFromHash();
      if (id) setActiveId(id);
    };
    window.addEventListener("popstate", onNavigate);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      window.removeEventListener("popstate", onNavigate);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("margin-sidebar", sidebarOpen ? "open" : "closed");
  }, [sidebarOpen]);

  const activeDocument = useMemo(
    () => tree.documents.find((doc) => doc.id === activeId) ?? null,
    [tree.documents, activeId],
  );

  const activeFolderName = useMemo(() => {
    if (!activeDocument?.folderId) return null;
    return tree.folders.find((folder) => folder.id === activeDocument.folderId)?.name ?? null;
  }, [activeDocument, tree.folders]);

  // On first load, reopen the last document, or the most recently edited one.
  useEffect(() => {
    if (!user) {
      autoOpened.current = false;
      return;
    }
    if (treeLoading || autoOpened.current) return;
    autoOpened.current = true;
    if (activeId && tree.documents.some((doc) => doc.id === activeId)) return;
    const lastId = localStorage.getItem("margin-last-doc");
    const target =
      tree.documents.find((doc) => doc.id === lastId) ??
      [...tree.documents].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (target) openDocument(target.id, { replace: true });
  }, [user, treeLoading, tree.documents, activeId, openDocument]);

  // A document can disappear when someone else deletes it.
  useEffect(() => {
    if (treeLoading || !activeId) return;
    if (!tree.documents.some((doc) => doc.id === activeId)) {
      setActiveId(null);
      if (window.location.hash.startsWith("#/doc/")) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    }
  }, [treeLoading, tree.documents, activeId]);

  const handleCreateDocument = useCallback(
    async (title, folderId = null, options = {}) => {
      const document = await workspace.createDocument(title, folderId, options);
      setAdminOpen(false);
      openDocument(document.id);
      return document;
    },
    [workspace, openDocument],
  );

  const handleImportFiles = useCallback(
    async (files, folderId = null) => {
      const result = await workspace.importDocuments(files, folderId);
      if (result.documents.length > 0) {
        setAdminOpen(false);
        openDocument(result.documents[0].id);
      }
      return result;
    },
    [workspace, openDocument],
  );

  const openDocumentFromSidebar = useCallback(
    (id) => {
      setAdminOpen(false);
      openDocument(id);
    },
    [openDocument],
  );

  const openAdminSettings = useCallback(() => {
    setAdminOpen(true);
    if (window.matchMedia(MOBILE_BREAKPOINT).matches) setSidebarOpen(false);
  }, []);

  const handleDeleteDocument = useCallback(
    async (id) => {
      const wasActive = id === activeId;
      await workspace.deleteDocument(id);
      if (wasActive) {
        setActiveId(null);
        localStorage.removeItem("margin-last-doc");
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    },
    [workspace, activeId],
  );

  const handleSignOut = useCallback(async () => {
    await logout();
    autoOpened.current = false;
    setAdminOpen(false);
    setActiveId(null);
    localStorage.removeItem("margin-last-doc");
    window.history.replaceState(null, "", window.location.pathname);
  }, [logout]);

  // The offline buffer is per document but not per user: when the signed-in account
  // goes away or changes, discard the records so the next account can never restore
  // the previous user's undelivered text. This covers explicit sign-out and the
  // 401 path alike; the first resolution of `user` after a page load must not clear,
  // or undelivered records would die before the same user signs back in.
  const previousUserId = useRef(null);
  useEffect(() => {
    const currentId = user?.id ?? null;
    const previous = previousUserId.current;
    previousUserId.current = currentId;
    if (previous && previous !== currentId) void clearAllOfflineRecords();
  }, [user]);

  useEffect(() => {
    if (!user?.isAdmin) setAdminOpen(false);
  }, [user]);

  if (publicId) {
    return (
      <PublicDocumentPage
        documentId={publicId}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  if (authLoading) {
    return (
      <div className="splash">
        <LogoMark size={42} />
        <p className="splash-text">Opening Margin…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        onLogin={login}
        onRegister={register}
        busy={busy}
        error={error}
        onClearError={clearError}
        theme={theme}
        onToggleTheme={toggleTheme}
        allowRegister={authConfig.selfSignupEnabled || !authConfig.hasUsers}
        firstUser={!authConfig.hasUsers}
      />
    );
  }

  if (pendingPassword) {
    return (
      <PasswordSetupPage
        user={user}
        onComplete={updateUser}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <div className={`app-shell${sidebarOpen ? "" : " sidebar-closed"}`}>
      <Sidebar
        open={sidebarOpen}
        user={user}
        isOwner={isOwner}
        tree={tree}
        activeDocumentId={activeId}
        theme={theme}
        onToggleTheme={toggleTheme}
        onClose={() => setSidebarOpen(false)}
        onOpenDocument={openDocumentFromSidebar}
        onOpenAdmin={openAdminSettings}
        onCreateDocument={handleCreateDocument}
        onImportFiles={handleImportFiles}
        onCreateFolder={workspace.createFolder}
        onRenameDocument={workspace.renameDocument}
        onDeleteDocument={handleDeleteDocument}
        onMoveDocument={workspace.moveDocument}
        onRenameFolder={workspace.renameFolder}
        onDeleteFolder={workspace.deleteFolder}
        onMoveFolder={workspace.moveFolder}
        onRefreshTree={workspace.refresh}
        onSignOut={handleSignOut}
        onUpdateUser={updateUser}
        onAccountDeleted={handleSignOut}
      />

      <main className="app-main">
        {adminOpen && user.isAdmin ? (
          <AdminSettings user={user} onClose={() => setAdminOpen(false)} />
        ) : treeLoading ? (
          <div className="main-loading">
            <div className="spinner" aria-label="Loading documents" />
          </div>
        ) : workspace.error ? (
          <div className="main-error">
            <h1>We couldn't load your documents</h1>
            <p>{workspace.error}</p>
            <button type="button" className="btn secondary" onClick={() => workspace.refresh()}>
              Try again
            </button>
          </div>
        ) : activeDocument ? (
          <EditorPane
            key={activeDocument.id}
            document={activeDocument}
            folderName={activeFolderName}
            user={user}
            onRenameDocument={(title) => workspace.renameDocument(activeDocument.id, title)}
            onAccessChanged={workspace.refresh}
            onToggleSidebar={() => setSidebarOpen((open) => !open)}
            sidebarOpen={sidebarOpen}
            theme={theme}
          />
        ) : (
          <EmptyState
            user={user}
            documents={tree.documents}
            onOpenDocument={openDocumentFromSidebar}
            onCreateDocument={() => handleCreateDocument("", null)}
            onToggleSidebar={() => setSidebarOpen((open) => !open)}
            sidebarOpen={sidebarOpen}
          />
        )}
      </main>
    </div>
  );
}
