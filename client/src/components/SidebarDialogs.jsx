import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { AlertCircle, Folder, Loader, Lock, Users } from "./Icons.jsx";
import {
  folderDisplayName,
  getFolderOptions,
  getSubtreeIds,
} from "./DocumentTree.jsx";

const MAX_NAME_LENGTH = 80;

function quote(value) {
  return `“${value}”`;
}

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

function getCopy(dialog) {
  switch (dialog.type) {
    case "create-document":
      return {
        title: "New document",
        description: dialog.folderName
          ? `It will be created inside ${quote(dialog.folderName)}.`
          : "It will be created at the workspace root.",
        submit: "Create document",
        busy: "Creating…",
        fieldLabel: "Title",
        placeholder: "Untitled document",
        hint: "Leave blank to use “Untitled document”.",
      };
    case "create-folder":
      return {
        title: "New folder",
        description: dialog.folderName
          ? `It will be created inside ${quote(dialog.folderName)}.`
          : "It will be created at the workspace root.",
        submit: "Create folder",
        busy: "Creating…",
        fieldLabel: "Name",
        placeholder: "Research notes",
      };
    case "rename-document":
      return {
        title: "Rename document",
        description: "Choose a new title. Everyone in the workspace will see it.",
        submit: "Save changes",
        busy: "Saving…",
        fieldLabel: "Title",
        placeholder: "Document title",
      };
    case "rename-folder":
      return {
        title: "Rename folder",
        description: "Choose a new name. Everyone in the workspace will see it.",
        submit: "Save changes",
        busy: "Saving…",
        fieldLabel: "Name",
        placeholder: "Folder name",
      };
    case "move-document":
      return {
        title: "Move document",
        description: `Choose a new home for ${quote(dialog.name)}.`,
        submit: "Move",
        busy: "Moving…",
      };
    case "move-folder":
      return {
        title: "Move folder",
        description: `Choose a new home for ${quote(dialog.name)}.`,
        submit: "Move",
        busy: "Moving…",
      };
    case "delete-document":
      return {
        title: "Delete document",
        description: `${quote(dialog.name)} will be deleted for everyone in the workspace. This can't be undone.`,
        submit: "Delete document",
        busy: "Deleting…",
        danger: true,
      };
    case "delete-folder":
      return {
        title: "Delete folder",
        description: `Deleting ${quote(
          dialog.name,
        )} also deletes its subfolders and every document inside them, for everyone. This can't be undone.`,
        submit: "Delete folder",
        busy: "Deleting…",
        danger: true,
      };
    default:
      return { title: "Workspace action", description: "", submit: "Save", busy: "Saving…" };
  }
}

function initialDestination(dialog, folderOptions) {
  const current =
    dialog.type === "move-document"
      ? dialog.folderId
      : dialog.type === "move-folder"
        ? dialog.parentId
        : null;
  if (current == null) return null;
  const match = folderOptions.some(({ folder }) => String(folder.id) === String(current));
  return match ? String(current) : null;
}

export default function SidebarDialogs({
  dialog,
  folders,
  currentUser,
  onCancel,
  onCreateDocument,
  onCreateFolder,
  onRenameDocument,
  onRenameFolder,
  onDeleteDocument,
  onDeleteFolder,
  onMoveDocument,
  onMoveFolder,
}) {
  const copy = useMemo(() => getCopy(dialog), [dialog]);
  const hasInput = Boolean(copy.fieldLabel);
  const isMove = dialog.type === "move-document" || dialog.type === "move-folder";

  const excludedIds = useMemo(
    () => (dialog.type === "move-folder" ? getSubtreeIds(folders, dialog.id) : new Set()),
    [dialog.type, dialog.id, folders],
  );

  const folderOptions = useMemo(() => {
    if (!isMove) return [];
    return getFolderOptions(folders).filter(
      ({ folder }) => !excludedIds.has(String(folder.id)),
    );
  }, [folders, excludedIds, isMove]);

  const [value, setValue] = useState(() =>
    dialog.type === "rename-document" || dialog.type === "rename-folder" ? dialog.name ?? "" : "",
  );
  const [destination, setDestination] = useState(() => initialDestination(dialog, folderOptions));
  const [visibility, setVisibility] = useState("inherit");
  const [people, setPeople] = useState([]);
  const [peopleLoaded, setPeopleLoaded] = useState(false);
  const [peopleLoading, setPeopleLoading] = useState(false);
  const [peopleError, setPeopleError] = useState("");
  const [invitedIds, setInvitedIds] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const headingId = useId();
  const descriptionId = useId();
  const inputId = useId();
  const dialogRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const root = dialogRef.current;
    if (!root) return;
    const target = root.querySelector("[data-autofocus]");
    if (!target) return;
    target.focus();
    if (target instanceof HTMLInputElement && target.type === "text") target.select();
  }, []);

  useEffect(() => {
    if (dialog.type !== "create-document" || visibility !== "restricted" || peopleLoaded) {
      return undefined;
    }

    let cancelled = false;
    const folderId = dialog.folderId ?? null;
    setPeopleLoading(true);
    setPeopleError("");
    const path = folderId ? `/folders/${folderId}/access` : "/users";
    api(path)
      .then((data) => {
        if (cancelled) return;
        setPeople(folderId ? data.access?.users ?? [] : data.users ?? []);
        setPeopleLoaded(true);
      })
      .catch((loadError) => {
        if (!cancelled) setPeopleError(errorMessage(loadError));
      })
      .finally(() => {
        if (!cancelled) setPeopleLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [dialog.type, dialog.folderId, visibility, peopleLoaded]);

  const otherPeople = useMemo(
    () =>
      people.filter(
        (person) => person.id !== currentUser?.id && !person.disabled,
      ),
    [people, currentUser?.id],
  );

  function toggleInvite(userId) {
    setInvitedIds((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (busy) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
        return;
      }

      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;

      const candidates = Array.from(
        root.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);

      // A native radio group is one tab stop; keep only its checked radio.
      const radioGroups = new Map();
      for (const element of candidates) {
        if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name) {
          continue;
        }
        const group = radioGroups.get(element.name) ?? [];
        group.push(element);
        radioGroups.set(element.name, group);
      }
      const radioRepresentatives = new Set();
      for (const group of radioGroups.values()) {
        radioRepresentatives.add(group.find((radio) => radio.checked) ?? group[0]);
      }

      const focusable = candidates.filter((element) => {
        if (element instanceof HTMLInputElement && element.type === "radio" && element.name) {
          return radioRepresentatives.has(element);
        }
        return true;
      });

      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }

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
  }, [busy, onCancel]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    setError(null);
    const trimmed = value.trim();

    if (dialog.type === "create-folder" || dialog.type === "rename-folder") {
      if (!trimmed) {
        setError("Enter a folder name.");
        inputRef.current?.focus();
        return;
      }
    }

    if (dialog.type === "rename-document" && !trimmed) {
      setError("Enter a title.");
      inputRef.current?.focus();
      return;
    }

    if (trimmed.length > MAX_NAME_LENGTH) {
      setError(`Keep it to ${MAX_NAME_LENGTH} characters or fewer.`);
      inputRef.current?.focus();
      return;
    }

    setBusy(true);

    try {
      switch (dialog.type) {
        case "create-document":
          await onCreateDocument(trimmed, dialog.folderId ?? null, {
            visibility,
            userIds: visibility === "restricted" ? [...invitedIds] : [],
          });
          break;
        case "create-folder":
          await onCreateFolder(trimmed, dialog.parentId ?? null);
          break;
        case "rename-document":
          await onRenameDocument(dialog.id, trimmed);
          break;
        case "rename-folder":
          await onRenameFolder(dialog.id, trimmed);
          break;
        case "move-document":
          await onMoveDocument(dialog.id, destination);
          break;
        case "move-folder":
          await onMoveFolder(dialog.id, destination);
          break;
        case "delete-document":
          await onDeleteDocument(dialog.id);
          break;
        case "delete-folder":
          await onDeleteFolder(dialog.id);
          break;
        default:
          break;
      }
      onCancel();
    } catch (submitError) {
      setError(errorMessage(submitError));
      setBusy(false);
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onCancel();
  }

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog sidebar-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        aria-busy={busy || undefined}
      >
        <h2 id={headingId}>{copy.title}</h2>
        <p className="dialog-sub" id={descriptionId}>
          {copy.description}
        </p>

        <form onSubmit={handleSubmit} noValidate>
          {hasInput ? (
            <div className="dialog-body">
              <div className="field">
                <label htmlFor={inputId}>{copy.fieldLabel}</label>
                <input
                  id={inputId}
                  ref={inputRef}
                  className="input"
                  type="text"
                  value={value}
                  onChange={(event) => {
                    setValue(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={copy.placeholder}
                  maxLength={MAX_NAME_LENGTH}
                  autoComplete="off"
                  spellCheck="false"
                  data-autofocus
                  disabled={busy}
                  aria-invalid={error ? "true" : undefined}
                />
                {copy.hint ? <span className="hint">{copy.hint}</span> : null}
              </div>
            </div>
          ) : null}

          {dialog.type === "create-document" ? (
            <div className="dialog-body sidebar-access-body">
              <fieldset className="sidebar-access-fieldset">
                <legend>Who can see this?</legend>
                <label
                  className={`sidebar-access-option${
                    visibility !== "restricted" ? " is-selected" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="document-visibility"
                    value="inherit"
                    checked={visibility !== "restricted"}
                    onChange={() => {
                      setVisibility("inherit");
                      if (error) setError(null);
                    }}
                    disabled={busy}
                  />
                  <span className="sidebar-access-icon" aria-hidden="true">
                    <Users size={16} />
                  </span>
                  <span className="sidebar-access-copy">
                    <span className="sidebar-access-title">
                      {dialog.folderId
                        ? "Everyone with folder access"
                        : "Everyone in the workspace"}
                    </span>
                    <span className="sidebar-access-hint">
                      {dialog.folderId
                        ? "Uses the folder’s access; nobody outside the folder can see it."
                        : "Anyone can find and open it."}
                    </span>
                  </span>
                </label>
                <label
                  className={`sidebar-access-option${
                    visibility === "restricted" ? " is-selected" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="document-visibility"
                    value="restricted"
                    checked={visibility === "restricted"}
                    onChange={() => {
                      setVisibility("restricted");
                      if (error) setError(null);
                    }}
                    disabled={busy}
                  />
                  <span className="sidebar-access-icon" aria-hidden="true">
                    <Lock size={16} />
                  </span>
                  <span className="sidebar-access-copy">
                    <span className="sidebar-access-title">Only people I choose</span>
                    <span className="sidebar-access-hint">
                      Choose who can open it below.
                    </span>
                  </span>
                </label>
              </fieldset>

              {visibility === "restricted" ? (
                <fieldset className="sidebar-invite-fieldset">
                  <legend>Invite people</legend>
                  <p className="sidebar-invite-hint">
                    {dialog.folderId
                      ? "Only people with access to the folder are shown."
                      : "Select the people who should be able to find and open this document."}
                  </p>

                  {peopleLoading ? (
                    <div className="sidebar-invite-loading" role="status">
                      <Loader size={14} className="sidebar-spin" aria-hidden="true" />
                      Loading people…
                    </div>
                  ) : peopleError ? (
                    <div className="sidebar-invite-error" role="alert">
                      <AlertCircle size={14} aria-hidden="true" />
                      <span>{peopleError}</span>
                    </div>
                  ) : otherPeople.length === 0 ? (
                    <p className="sidebar-invite-empty">
                      {dialog.folderId
                        ? "There are no other people with access to this folder yet."
                        : "There are no other accounts yet. An administrator can create accounts in Admin settings."}
                    </p>
                  ) : (
                    <div className="sidebar-invite-list">
                      {otherPeople.map((person) => (
                        <label key={person.id} className="sidebar-invite-person">
                          <input
                            type="checkbox"
                            checked={invitedIds.has(person.id)}
                            onChange={() => toggleInvite(person.id)}
                            disabled={busy}
                            aria-label={`Invite ${person.username}`}
                          />
                          <span
                            className="avatar sm sidebar-invite-avatar"
                            style={person.color ? { backgroundColor: person.color } : undefined}
                            aria-hidden="true"
                          >
                            {initialsFor(person.username)}
                          </span>
                          <span className="sidebar-invite-name">{person.username}</span>
                          {person.isAdmin ? (
                            <span className="sidebar-invite-badge">Admin</span>
                          ) : null}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              ) : null}
            </div>
          ) : null}

          {isMove ? (
            <div className="dialog-body sidebar-move-body">
              <fieldset className="sidebar-move-fieldset">
                <legend className="sr-only">Destination</legend>
                <div className="sidebar-move-list">
                  <label className="sidebar-move-option">
                    <input
                      type="radio"
                      name="sidebar-move-destination"
                      value="root"
                      checked={destination === null}
                      onChange={() => {
                        setDestination(null);
                        if (error) setError(null);
                      }}
                      disabled={busy}
                      data-autofocus={destination === null ? true : undefined}
                    />
                    <span className="sidebar-choice-icon" aria-hidden="true">
                      <Folder size={16} />
                    </span>
                    <span className="sidebar-choice-label">Workspace root</span>
                  </label>
                  {folderOptions.map(({ folder, depth }) => {
                    const id = String(folder.id);
                    return (
                      <label
                        key={id}
                        className="sidebar-move-option"
                        style={{ "--choice-indent": `${Math.min(depth, 6) * 14}px` }}
                      >
                        <input
                          type="radio"
                          name="sidebar-move-destination"
                          value={id}
                          checked={destination === id}
                          onChange={() => {
                            setDestination(id);
                            if (error) setError(null);
                          }}
                          disabled={busy}
                          data-autofocus={destination === id ? true : undefined}
                        />
                        <span className="sidebar-choice-icon" aria-hidden="true">
                          <Folder size={16} />
                        </span>
                        <span className="sidebar-choice-label">{folderDisplayName(folder)}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>
          ) : null}

          {error ? (
            <div className="form-error sidebar-form-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="dialog-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={onCancel}
              disabled={busy}
              data-autofocus={hasInput || isMove ? undefined : true}
            >
              Cancel
            </button>
            <button type="submit" className={`btn ${copy.danger ? "danger" : "primary"}`} disabled={busy}>
              {busy ? (
                <>
                  <Loader size={15} className="sidebar-spin" aria-hidden="true" />
                  {copy.busy}
                </>
              ) : (
                copy.submit
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
