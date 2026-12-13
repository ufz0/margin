import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { AlertCircle, Loader } from "./Icons.jsx";

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

const DIALOG_COPY = {
  username: {
    title: "Change username",
    description: "Your username is how your team sees you in the workspace.",
    submit: "Save changes",
    busy: "Saving…",
  },
  password: {
    title: "Change password",
    description: "Choose a new password. Your other sessions will be signed out.",
    submit: "Update password",
    busy: "Updating…",
  },
  delete: {
    title: "Delete account",
    description:
      "This permanently deletes your account and signs you out. Folders and documents you created are transferred to the workspace owner, and your documents become private again. This can't be undone.",
    submit: "Delete account",
    busy: "Deleting…",
    danger: true,
  },
};

function validate(type, fields) {
  switch (type) {
    case "username": {
      const name = fields.username.trim();
      if (!name) return "Enter a username.";
      if (name.length < 2) return "Use at least 2 characters.";
      if (name.length > 32) return "Use 32 characters or fewer.";
      if (!USERNAME_PATTERN.test(name)) {
        return "Use only letters, numbers, periods, underscores, or hyphens.";
      }
      return "";
    }
    case "password": {
      if (!fields.current) return "Enter your current password.";
      if (!fields.next) return "Enter a new password.";
      if (fields.next.length < 8) return "Use at least 8 characters.";
      if (fields.next.length > 128) return "Use 128 characters or fewer.";
      if (fields.next !== fields.confirm) return "Passwords don't match.";
      if (fields.next === fields.current) {
        return "Choose a password different from your current one.";
      }
      return "";
    }
    case "delete":
      if (!fields.password) return "Enter your password to confirm.";
      return "";
    default:
      return "";
  }
}

/**
 * Self-service account dialogs opened from the account menu: change username,
 * change password, or delete the account. Each dialog owns its validation and
 * its request; the server re-validates everything and is the source of truth.
 */
export default function AccountDialog({
  type,
  user,
  onClose,
  onUpdatedUser,
  onAccountDeleted,
}) {
  const copy = DIALOG_COPY[type];
  const [username, setUsername] = useState(user?.username ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const headingId = useId();
  const descriptionId = useId();
  const fieldId = useId();
  const dialogRef = useRef(null);
  const firstFieldRef = useRef(null);

  useEffect(() => {
    const target =
      firstFieldRef.current ?? dialogRef.current?.querySelector("[data-autofocus]");
    if (!target) return;
    target.focus();
    if (target instanceof HTMLInputElement && target.type === "text") target.select();
  }, []);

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

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    const problem = validate(type, { username, current, next, confirm, password });
    if (problem) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError("");
    try {
      if (type === "username") {
        const data = await api("/auth/username", {
          method: "PATCH",
          body: { username: username.trim() },
        });
        onUpdatedUser?.(data.user);
      } else if (type === "password") {
        await api("/auth/password", {
          method: "POST",
          body: { currentPassword: current, newPassword: next },
        });
      } else {
        await api("/auth/account", { method: "DELETE", body: { password } });
        onAccountDeleted?.();
      }
      onClose();
    } catch (submitError) {
      setError(submitError?.message || "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  const change = (setter) => (event) => {
    setter(event.target.value);
    if (error) setError("");
  };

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
          <div className="dialog-body">
            {type === "username" ? (
              <div className="field">
                <label htmlFor={fieldId}>New username</label>
                <input
                  id={fieldId}
                  ref={firstFieldRef}
                  className="input"
                  type="text"
                  value={username}
                  onChange={change(setUsername)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={32}
                  data-autofocus
                  disabled={busy}
                  aria-invalid={error ? "true" : undefined}
                />
                <span className="hint">
                  2–32 characters. Letters, numbers, periods, underscores, and hyphens.
                </span>
              </div>
            ) : null}

            {type === "password" ? (
              <>
                <div className="field">
                  <label htmlFor={`${fieldId}-current`}>Current password</label>
                  <input
                    id={`${fieldId}-current`}
                    ref={firstFieldRef}
                    className="input"
                    type="password"
                    value={current}
                    onChange={change(setCurrent)}
                    autoComplete="current-password"
                    maxLength={128}
                    data-autofocus
                    disabled={busy}
                    aria-invalid={error ? "true" : undefined}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`${fieldId}-new`}>New password</label>
                  <input
                    id={`${fieldId}-new`}
                    className="input"
                    type="password"
                    value={next}
                    onChange={change(setNext)}
                    autoComplete="new-password"
                    maxLength={128}
                    disabled={busy}
                    aria-invalid={error ? "true" : undefined}
                  />
                  <span className="hint">Use at least 8 characters.</span>
                </div>
                <div className="field">
                  <label htmlFor={`${fieldId}-confirm`}>Confirm new password</label>
                  <input
                    id={`${fieldId}-confirm`}
                    className="input"
                    type="password"
                    value={confirm}
                    onChange={change(setConfirm)}
                    autoComplete="new-password"
                    maxLength={128}
                    disabled={busy}
                    aria-invalid={error ? "true" : undefined}
                  />
                </div>
              </>
            ) : null}

            {type === "delete" ? (
              <div className="field">
                <label htmlFor={fieldId}>Your password</label>
                <input
                  id={fieldId}
                  ref={firstFieldRef}
                  className="input"
                  type="password"
                  value={password}
                  onChange={change(setPassword)}
                  autoComplete="current-password"
                  maxLength={128}
                  data-autofocus
                  disabled={busy}
                  aria-invalid={error ? "true" : undefined}
                />
              </div>
            ) : null}
          </div>

          {error ? (
            <div className="form-error sidebar-form-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="dialog-actions">
            <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className={`btn ${copy.danger ? "danger" : "primary"}`}
              disabled={busy}
            >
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