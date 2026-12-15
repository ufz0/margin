import { FileText, Folder, PanelLeft, Plus, Users } from "./Icons.jsx";

function timeAgo(timestamp) {
  const seconds = Math.max(1, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function EmptyState({
  user,
  documents,
  onOpenDocument,
  onCreateDocument,
  onToggleSidebar,
  sidebarOpen,
}) {
  const recent = [...documents].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  const hasDocuments = documents.length > 0;

  return (
    <div className="empty-state">
      <header className="empty-topbar">
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
        >
          <PanelLeft />
        </button>
      </header>

      <div className="empty-content">
        <div className="empty-mark" aria-hidden="true">
          <svg width="52" height="52" viewBox="0 0 32 32" fill="none">
            <path d="M10.5 24V8" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
            <path d="M16 24V8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.5" />
            <path d="M21.5 24V8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.5" />
            <path d="M15.6 12.5h9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.22" />
            <path d="M15.6 16.5h9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.22" />
            <path d="M15.6 20.5h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.22" />
          </svg>
        </div>

        <h1 className="empty-title">
          {hasDocuments ? `Welcome back, ${user.username}` : "A calm place to write together"}
        </h1>
        <p className="empty-copy">
          {hasDocuments
            ? "Choose a document from the sidebar, or start a new one."
            : "Create your first document. Share the workspace with a teammate and you will see their cursor as they type."}
        </p>

        <button type="button" className="btn primary empty-action" onClick={onCreateDocument}>
          <Plus size={16} />
          New document
        </button>

        {hasDocuments && (
          <section className="recent" aria-labelledby="recent-heading">
            <h2 id="recent-heading" className="recent-heading">
              Recently edited
            </h2>
            <ul className="recent-list">
              {recent.map((doc) => (
                <li key={doc.id}>
                  <button type="button" className="recent-row" onClick={() => onOpenDocument(doc.id)}>
                    <span className="recent-icon" aria-hidden="true">
                      <FileText size={17} />
                    </span>
                    <span className="recent-name truncate">{doc.title || "Untitled document"}</span>
                    <span className="recent-time">{timeAgo(doc.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <aside className="empty-note">
          <span className="empty-note-icon" aria-hidden="true">
            <Users size={16} />
          </span>
          <p>
            <strong>Built for two.</strong> Documents sync live. Teammates appear with their name and
            cursor while they edit — no refresh needed.
          </p>
        </aside>

        <p className="empty-hint">
          <Folder size={14} aria-hidden="true" />
          Organize documents into folders from the sidebar.
        </p>
      </div>
    </div>
  );
}
