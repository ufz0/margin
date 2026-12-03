import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { AlertCircle, CheckCircle, Loader, Trash } from "../components/Icons.jsx";

function initialsFor(name) {
  const clean = String(name || "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function formatDate(timestamp) {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function passwordValidation(password, confirm) {
  if (!password) return "Enter a new password.";
  if (password.length < 8) return "Use at least 8 characters.";
  if (password.length > 128) return "Use 128 characters or fewer.";
  if (password !== confirm) return "Passwords don't match.";
  return "";
}

function Switch({ checked, label, onChange, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      className="admin-switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      disabled={disabled}
    >
      <span className="admin-switch-thumb" />
    </button>
  );
}

export default function AdminMemberDialog({
  member,
  currentUser,
  onClose,
  onUpdated,
  onDeleted,
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const headingId = useId();
  const descriptionId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const dialogRef = useRef(null);
  const isSelf = member.id === currentUser?.id;

  useEffect(() => {
    dialogRef.current?.querySelector("[data-autofocus]")?.focus();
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
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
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

  async function update(patch, kind, message) {
    if (busy) return;
    setBusy(kind);
    setError("");
    setSuccess("");
    try {
      const data = await api(`/admin/users/${member.id}`, {
        method: "PATCH",
        body: patch,
      });
      onUpdated(data.user);
      setSuccess(message(data.user));
    } catch (updateError) {
      setError(updateError.message);
    } finally {
      setBusy("");
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    if (busy) return;
    const validation = passwordValidation(password, confirm);
    if (validation) {
      setPasswordError(validation);
      return;
    }

    setPasswordError("");
    setBusy("password");
    setError("");
    setSuccess("");
    try {
      const data = await api(`/admin/users/${member.id}`, {
        method: "PATCH",
        body: { password },
      });
      onUpdated(data.user);
      setPassword("");
      setConfirm("");
      setSuccess(
        isSelf
          ? "Password updated. Other sessions were signed out."
          : "Password updated. Their sessions were signed out.",
      );
    } catch (updateError) {
      setError(updateError.message);
    } finally {
      setBusy("");
    }
  }

  async function deleteMember() {
    if (busy || isSelf) return;
    setBusy("delete");
    setError("");
    try {
      await api(`/admin/users/${member.id}`, { method: "DELETE" });
      onDeleted(member);
    } catch (deleteError) {
      setError(deleteError.message);
      setBusy("");
      setConfirmDelete(false);
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog admin-member-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        aria-busy={busy || undefined}
      >
        <div className="admin-member-dialog-head">
          <span
            className="avatar lg"
            style={{ backgroundColor: member.color }}
            aria-hidden="true"
          >
            {initialsFor(member.username)}
          </span>
          <div className="admin-member-dialog-title">
            <h2 id={headingId}>Manage {member.username}</h2>
            <p id={descriptionId}>
              Joined {formatDate(member.createdAt)}
              {isSelf ? " · This is your account" : ""}
            </p>
          </div>
          <div className="admin-member-dialog-badges">
            {member.isAdmin ? <span className="badge accent">Admin</span> : null}
            {member.disabled ? (
              <span className="badge admin-member-disabled-badge">Disabled</span>
            ) : null}
          </div>
        </div>

        {isSelf ? (
          <p className="admin-member-self-note">
            You can change your password here, but you can't disable, demote or delete your own
            account.
          </p>
        ) : null}

        <div className="admin-member-section">
          <div className="admin-setting-row admin-member-setting">
            <div>
              <h3>Administrator</h3>
              <p>Administrators can manage accounts, signup settings and every document.</p>
            </div>
            <Switch
              checked={member.isAdmin}
              label={`Administrator access for ${member.username}`}
              onChange={() =>
                update(
                  { isAdmin: !member.isAdmin },
                  "admin",
                  (updated) =>
                    updated.isAdmin
                      ? "Administrator access granted."
                      : "Administrator access removed.",
                )
              }
              disabled={isSelf || Boolean(busy)}
            />
          </div>

          <div className="admin-setting-row admin-member-setting">
            <div>
              <h3>Account enabled</h3>
              <p>
                Disabled accounts are signed out immediately and can't sign in until enabled
                again.
              </p>
            </div>
            <Switch
              checked={!member.disabled}
              label={`Account enabled for ${member.username}`}
              onChange={() =>
                update(
                  { disabled: !member.disabled },
                  "status",
                  (updated) =>
                    updated.disabled
                      ? "Account disabled and signed out."
                      : "Account enabled. They can sign in again.",
                )
              }
              disabled={isSelf || Boolean(busy)}
            />
          </div>
        </div>

        <form className="admin-member-password" onSubmit={submitPassword} noValidate>
          <div className="admin-member-section-head">
            <h3>Change password</h3>
            <p>
              Set a new password for this account.
              {isSelf ? " Your current session stays signed in." : " Their sessions are signed out."}
            </p>
          </div>
          <div className="admin-member-password-grid">
            <div className="field">
              <label htmlFor={passwordId}>New password</label>
              <input
                id={passwordId}
                className="input"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (passwordError) setPasswordError("");
                  if (error) setError("");
                }}
                autoComplete="new-password"
                maxLength={128}
                disabled={Boolean(busy)}
                aria-invalid={passwordError ? "true" : undefined}
              />
            </div>
            <div className="field">
              <label htmlFor={confirmId}>Confirm password</label>
              <input
                id={confirmId}
                className="input"
                type="password"
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  if (passwordError) setPasswordError("");
                  if (error) setError("");
                }}
                autoComplete="new-password"
                maxLength={128}
                disabled={Boolean(busy)}
                aria-invalid={passwordError ? "true" : undefined}
              />
            </div>
          </div>
          {passwordError ? (
            <p className="admin-field-error" role="alert">
              {passwordError}
            </p>
          ) : null}
          <div className="admin-member-password-actions">
            <button type="submit" className="btn secondary sm" disabled={Boolean(busy)}>
              {busy === "password" ? (
                <Loader size={14} className="admin-spin" aria-hidden="true" />
              ) : null}
              {busy === "password" ? "Updating…" : "Update password"}
            </button>
          </div>
        </form>

        {error ? (
          <div className="form-error admin-member-message" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}
        {success ? (
          <div className="admin-success admin-member-message" role="status">
            <CheckCircle size={15} aria-hidden="true" />
            <span>{success}</span>
          </div>
        ) : null}

        <div className="admin-member-danger">
          <div>
            <h3>Delete account</h3>
            <p>
              Permanently removes the account. Folders and documents they created are transferred
              to you.
            </p>
          </div>
          {confirmDelete ? (
            <div className="admin-member-delete-confirm">
              <p>Delete {member.username} permanently?</p>
              <div>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => setConfirmDelete(false)}
                  disabled={busy === "delete"}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn danger sm"
                  onClick={deleteMember}
                  disabled={busy === "delete"}
                >
                  {busy === "delete" ? (
                    <Loader size={14} className="admin-spin" aria-hidden="true" />
                  ) : (
                    <Trash size={14} aria-hidden="true" />
                  )}
                  {busy === "delete" ? "Deleting…" : "Delete account"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn danger sm"
              onClick={() => setConfirmDelete(true)}
              disabled={isSelf || Boolean(busy)}
            >
              <Trash size={14} aria-hidden="true" />
              Delete account
            </button>
          )}
        </div>

        <div className="dialog-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={onClose}
            disabled={Boolean(busy)}
            data-autofocus
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
