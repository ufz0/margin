import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api.js";
import { AlertCircle, Globe, Loader, Lock } from "./Icons.jsx";
import "./access.css";

function errorMessage(error) {
  if (error && typeof error.message === "string" && error.message.trim()) return error.message;
  return "Something went wrong. Try again.";
}

function initialsFor(name) {
  const clean = String(name || "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

export default function AccessDialog({
  kind = "document",
  resource,
  onClose,
  onSaved,
}) {
  const isFolder = kind === "folder";
  const endpoint = isFolder ? "folders" : "documents";
  const broadVisibility = isFolder ? "workspace" : "inherit";
  const resourceTitle =
    (isFolder ? resource?.name : resource?.title) ||
    (isFolder ? "Untitled folder" : "Untitled document");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [people, setPeople] = useState([]);
  const [ownerId, setOwnerId] = useState(null);
  const [canManage, setCanManage] = useState(false);
  const [parentId, setParentId] = useState(resource?.parentId ?? resource?.folderId ?? null);
  const [visibility, setVisibility] = useState(
    resource?.visibility === "restricted" ? "restricted" : broadVisibility,
  );
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  const headingId = useId();
  const descriptionId = useId();
  const dialogRef = useRef(null);
  const nestedInFolder = parentId != null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    api(`/${endpoint}/${resource.id}/access`)
      .then((data) => {
        if (cancelled) return;
        const access = data.access ?? {};
        setPeople(access.users ?? []);
        setOwnerId(access.ownerId ?? null);
        setCanManage(Boolean(access.canManage));
        setParentId(access.parentId ?? access.folderId ?? null);
        setVisibility(
          access.visibility === "restricted" ? "restricted" : broadVisibility,
        );
        setSelected(new Set(access.userIds ?? []));
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [broadVisibility, endpoint, resource.id]);

  useEffect(() => {
    if (loading) return;
    const root = dialogRef.current;
    if (!root) return;
    const target = root.querySelector("[data-autofocus]") ?? root.querySelector("button");
    target?.focus({ preventScroll: true });
  }, [loading]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (busy) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeIndex = focusable.indexOf(document.activeElement);
      if (activeIndex === -1) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeIndex === 0) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeIndex === focusable.length - 1) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [busy, onClose]);

  const owner = people.find((person) => person.id === ownerId) ?? null;
  const others = people.filter((person) => person.id !== ownerId);

  function togglePerson(id) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (saveError) setSaveError("");
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy || !canManage) return;

    setBusy(true);
    setSaveError("");
    try {
      const data = await api(`/${endpoint}/${resource.id}/access`, {
        method: "PATCH",
        body: {
          visibility: visibility === "restricted" ? "restricted" : broadVisibility,
          userIds: [...selected],
        },
      });
      Promise.resolve(onSaved?.(data.access ?? null)).catch(() => {});
      onClose();
    } catch (error) {
      setSaveError(errorMessage(error));
      setBusy(false);
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog access-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        aria-busy={loading || busy || undefined}
      >
        <h2 id={headingId}>{isFolder ? "Folder access" : "Document access"}</h2>
        <p className="dialog-sub" id={descriptionId}>
          {isFolder
            ? `Choose who can see “${resourceTitle}” and the documents inside it.`
            : `Choose who can find and open “${resourceTitle}”.`}
        </p>

        {loading ? (
          <div className="access-loading" role="status">
            <Loader size={18} className="access-spin" aria-hidden="true" />
            Loading access…
          </div>
        ) : loadError ? (
          <>
            <div className="form-error access-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{loadError}</span>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn ghost" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="dialog-body">
              <fieldset className="access-visibility">
                <legend className="sr-only">
                  {isFolder ? "Who can see this folder?" : "Who can see this document?"}
                </legend>
                <label
                  className={`access-visibility-option${
                    visibility !== "restricted" ? " is-selected" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="access-visibility"
                    value={broadVisibility}
                    checked={visibility !== "restricted"}
                    onChange={() => {
                      setVisibility(broadVisibility);
                      if (saveError) setSaveError("");
                    }}
                    disabled={!canManage || busy}
                    data-autofocus={visibility !== "restricted" ? true : undefined}
                  />
                  <span className="access-visibility-icon" aria-hidden="true">
                    <Globe size={17} />
                  </span>
                  <span className="access-visibility-copy">
                    <span className="access-visibility-title">
                      {nestedInFolder ? "Everyone with folder access" : "Everyone in the workspace"}
                    </span>
                    <span className="access-visibility-hint">
                      {isFolder
                        ? nestedInFolder
                          ? "Anyone who can open the parent folder can see this folder."
                          : "Anyone in the workspace can see this folder."
                        : nestedInFolder
                          ? "Everyone who can open the folder, and nobody outside it."
                          : "Anyone in the workspace can find and open this document."}
                    </span>
                  </span>
                </label>
                <label
                  className={`access-visibility-option${
                    visibility === "restricted" ? " is-selected" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="access-visibility"
                    value="restricted"
                    checked={visibility === "restricted"}
                    onChange={() => {
                      setVisibility("restricted");
                      if (saveError) setSaveError("");
                    }}
                    disabled={!canManage || busy}
                    data-autofocus={visibility === "restricted" ? true : undefined}
                  />
                  <span className="access-visibility-icon" aria-hidden="true">
                    <Lock size={17} />
                  </span>
                  <span className="access-visibility-copy">
                    <span className="access-visibility-title">Only people with access</span>
                    <span className="access-visibility-hint">
                      The owner, administrators, and people you choose.
                    </span>
                  </span>
                </label>
              </fieldset>
            </div>

            {visibility === "restricted" ? (
              <div className="dialog-body access-people-body">
                <p className="access-people-label">Invite people</p>
                <p className="access-people-hint">
                  {isFolder
                    ? nestedInFolder
                      ? "Only people with access to the parent folder are shown."
                      : "Select who can find and open this folder."
                    : nestedInFolder
                      ? "Only people with access to the folder are shown."
                      : "Select who can find and open this document."}
                </p>
                <div className="access-people">
                  {owner ? (
                    <AccessPerson
                      person={owner}
                      checked
                      disabled
                      note="Owner · always has access"
                      badge="Owner"
                    />
                  ) : null}
                  {others.map((person) =>
                    person.isAdmin ? (
                      <AccessPerson
                        key={person.id}
                        person={person}
                        checked
                        disabled
                        note="Administrator · always has access"
                        badge="Admin"
                      />
                    ) : (
                      <AccessPerson
                        key={person.id}
                        person={person}
                        checked={selected.has(person.id)}
                        disabled={!canManage || busy}
                        note={selected.has(person.id) ? "Can open" : "No access"}
                        onToggle={() => togglePerson(person.id)}
                      />
                    ),
                  )}
                  {others.length === 0 ? (
                    <p className="access-people-empty">
                      {isFolder
                        ? nestedInFolder
                          ? "There are no other people with access to the parent folder yet."
                          : "There are no other accounts yet. An administrator can create them in Admin settings."
                        : nestedInFolder
                          ? "There are no other people with access to this folder yet."
                          : "There are no other accounts yet. An administrator can create them in Admin settings."}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {saveError ? (
              <div className="form-error access-error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{saveError}</span>
              </div>
            ) : null}

            <div className="dialog-actions">
              <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              {canManage ? (
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? (
                    <>
                      <Loader size={15} className="access-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : (
                    "Save access"
                  )}
                </button>
              ) : null}
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}

function AccessPerson({ person, checked, disabled, note, badge, onToggle }) {
  return (
    <label className={`access-person${checked ? " is-checked" : ""}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        aria-label={`Allow ${person.username}`}
      />
      <span
        className="avatar sm access-avatar"
        style={person.color ? { backgroundColor: person.color } : undefined}
        aria-hidden="true"
      >
        {initialsFor(person.username)}
      </span>
      <span className="access-person-text">
        <span className="access-person-name">
          {person.username}
          {badge ? <span className="access-badge">{badge}</span> : null}
        </span>
        <span className="access-person-note">{note}</span>
      </span>
    </label>
  );
}
