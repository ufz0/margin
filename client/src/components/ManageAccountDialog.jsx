import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, uploadAvatar } from "../lib/api";
import UserAvatar from "./UserAvatar.jsx";
import { AlertCircle, CheckCircle, Loader, Shield, Upload } from "./Icons.jsx";
import "./account.css";

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const AVATAR_TYPES = /^image\/(png|jpeg|gif|webp)$/;

function initialsFor(name) {
  const clean = String(name || "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function validateUsername(value) {
  const name = String(value).trim();
  if (!name) return "Enter a username.";
  if (name.length < 2) return "Use at least 2 characters.";
  if (name.length > 32) return "Use 32 characters or fewer.";
  if (!USERNAME_PATTERN.test(name)) {
    return "Use only letters, numbers, periods, underscores, or hyphens.";
  }
  return "";
}

function validatePassword({ current, next, confirm }) {
  if (!current) return "Enter your current password.";
  if (!next) return "Enter a new password.";
  if (next.length < 8) return "Use at least 8 characters.";
  if (next.length > 128) return "Use 128 characters or fewer.";
  if (next !== confirm) return "Passwords don't match.";
  if (next === current) return "Choose a password different from your current one.";
  return "";
}

/**
 * The window behind the account menu's "Manage account" entry: profile
 * picture, username, password and — for everyone except the workspace owner —
 * deleting the account. Each section owns its request and its validation; the
 * server re-validates everything and is the source of truth.
 */
export default function ManageAccountDialog({
  user,
  isOwner,
  onClose,
  onUpdatedUser,
  onAccountDeleted,
}) {
  const [username, setUsername] = useState(user?.username ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const headingId = useId();
  const descriptionId = useId();
  const usernameId = useId();
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();
  const deleteId = useId();
  const dialogRef = useRef(null);
  const fileInputRef = useRef(null);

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

  function sectionError(section) {
    return error?.section === section ? error.message : "";
  }

  async function handleFile(event) {
    const file = event.target.files?.[0];
    // Reset so picking the same file again still fires a change event.
    event.target.value = "";
    if (!file || busy) return;

    if (!AVATAR_TYPES.test(file.type)) {
      setError({ section: "picture", message: "Upload a PNG, JPEG, GIF, or WebP image." });
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setError({
        section: "picture",
        message: "Profile pictures must be 5 MB or smaller.",
      });
      return;
    }

    setBusy("picture");
    setError(null);
    setSuccess(null);
    try {
      const data = await uploadAvatar(file);
      onUpdatedUser?.(data.user);
    } catch (uploadError) {
      setError({
        section: "picture",
        message: uploadError?.message || "Couldn't upload that picture.",
      });
    } finally {
      setBusy("");
    }
  }

  async function removePicture() {
    if (busy) return;
    setBusy("picture");
    setError(null);
    setSuccess(null);
    try {
      const data = await api("/auth/avatar", { method: "DELETE" });
      onUpdatedUser?.(data.user);
    } catch (removeError) {
      setError({
        section: "picture",
        message: removeError?.message || "Couldn't remove that picture.",
      });
    } finally {
      setBusy("");
    }
  }

  async function submitUsername(event) {
    event.preventDefault();
    if (busy) return;
    const problem = validateUsername(username);
    if (problem) {
      setError({ section: "username", message: problem });
      return;
    }
    setBusy("username");
    setError(null);
    setSuccess(null);
    try {
      const data = await api("/auth/username", {
        method: "PATCH",
        body: { username: username.trim() },
      });
      onUpdatedUser?.(data.user);
    } catch (updateError) {
      setError({
        section: "username",
        message: updateError?.message || "Couldn't change the username.",
      });
    } finally {
      setBusy("");
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    if (busy) return;
    const problem = validatePassword({ current, next, confirm });
    if (problem) {
      setError({ section: "password", message: problem });
      return;
    }
    setBusy("password");
    setError(null);
    setSuccess(null);
    try {
      await api("/auth/password", {
        method: "POST",
        body: { currentPassword: current, newPassword: next },
      });
      setCurrent("");
      setNext("");
      setConfirm("");
      setSuccess({
        section: "password",
        message: "Password updated. Your other sessions were signed out.",
      });
    } catch (updateError) {
      setError({
        section: "password",
        message: updateError?.message || "Couldn't change the password.",
      });
    } finally {
      setBusy("");
    }
  }

  async function deleteAccount() {
    if (busy) return;
    if (!deletePassword) {
      setError({ section: "delete", message: "Enter your password to confirm." });
      return;
    }
    setBusy("delete");
    setError(null);
    setSuccess(null);
    try {
      await api("/auth/account", { method: "DELETE", body: { password: deletePassword } });
      onAccountDeleted?.();
      onClose();
    } catch (deleteError) {
      setError({
        section: "delete",
        message: deleteError?.message || "Couldn't delete the account.",
      });
      setBusy("");
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  const clearField = (setter) => (event) => {
    setter(event.target.value);
    if (error) setError(null);
    if (success) setSuccess(null);
  };

  const initials = initialsFor(user?.username);

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog sidebar-dialog manage-account-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        aria-busy={busy || undefined}
      >
        <header className="manage-account-head">
          <UserAvatar user={user} size="lg" initials={initials} />
          <div className="manage-account-title">
            <h2 id={headingId}>Manage account</h2>
            <p className="manage-account-sub" id={descriptionId}>
              Signed in as {user?.username}
              {user?.isAdmin ? (
                <>
                  {" "}
                  <span className="manage-account-role">
                    <Shield size={11} aria-hidden="true" />
                    Administrator
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </header>

        <section className="manage-account-section" aria-label="Profile picture">
          <h3>Profile picture</h3>
          <div className="manage-account-picture">
            <UserAvatar user={user} size="lg" initials={initials} />
            <div className="manage-account-picture-copy">
              <p>
                Shown everywhere your name is, including live cursors. Without
                one we use the colored initials.
              </p>
              <div className="manage-account-picture-actions">
                <button
                  type="button"
                  className="btn secondary sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={Boolean(busy)}
                >
                  <Upload size={14} aria-hidden="true" />
                  {user?.hasAvatar ? "Replace picture" : "Upload picture"}
                </button>
                {user?.hasAvatar ? (
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={removePicture}
                    disabled={Boolean(busy)}
                  >
                    {busy === "picture" ? (
                      <Loader size={14} className="manage-account-spin" aria-hidden="true" />
                    ) : null}
                    Remove
                  </button>
                ) : null}
              </div>
              <input
                ref={fileInputRef}
                className="manage-account-file-input"
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                onChange={handleFile}
                tabIndex={-1}
                aria-hidden="true"
              />
              <p className="hint">PNG, JPEG, GIF or WebP, up to 5 MB.</p>
            </div>
          </div>
          {sectionError("picture") ? (
            <div className="form-error manage-account-message" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{sectionError("picture")}</span>
            </div>
          ) : null}
        </section>

        <section className="manage-account-section" aria-label="Username">
          <h3>Username</h3>
          <form onSubmit={submitUsername} noValidate>
            <div className="field">
              <label htmlFor={usernameId}>New username</label>
              <input
                id={usernameId}
                className="input"
                type="text"
                value={username}
                onChange={clearField(setUsername)}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={32}
                disabled={Boolean(busy)}
                aria-invalid={sectionError("username") ? "true" : undefined}
              />
              <span className="hint">
                2–32 characters. Letters, numbers, periods, underscores, and hyphens.
              </span>
            </div>
            {sectionError("username") ? (
              <div className="form-error manage-account-message" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{sectionError("username")}</span>
              </div>
            ) : null}
            <div className="manage-account-actions">
              <button
                type="submit"
                className="btn secondary sm"
                disabled={Boolean(busy)}
              >
                {busy === "username" ? (
                  <Loader size={14} className="manage-account-spin" aria-hidden="true" />
                ) : null}
                Save changes
              </button>
            </div>
          </form>
        </section>

        <section className="manage-account-section" aria-label="Password">
          <h3>Password</h3>
          <form onSubmit={submitPassword} noValidate>
            <div className="manage-account-fields">
              <div className="field">
                <label htmlFor={currentId}>Current password</label>
                <input
                  id={currentId}
                  className="input"
                  type="password"
                  value={current}
                  onChange={clearField(setCurrent)}
                  autoComplete="current-password"
                  maxLength={128}
                  disabled={Boolean(busy)}
                  aria-invalid={sectionError("password") ? "true" : undefined}
                />
              </div>
              <div className="field">
                <label htmlFor={nextId}>New password</label>
                <input
                  id={nextId}
                  className="input"
                  type="password"
                  value={next}
                  onChange={clearField(setNext)}
                  autoComplete="new-password"
                  maxLength={128}
                  disabled={Boolean(busy)}
                  aria-invalid={sectionError("password") ? "true" : undefined}
                />
                <span className="hint">Use at least 8 characters.</span>
              </div>
              <div className="field">
                <label htmlFor={confirmId}>Confirm new password</label>
                <input
                  id={confirmId}
                  className="input"
                  type="password"
                  value={confirm}
                  onChange={clearField(setConfirm)}
                  autoComplete="new-password"
                  maxLength={128}
                  disabled={Boolean(busy)}
                  aria-invalid={sectionError("password") ? "true" : undefined}
                />
              </div>
            </div>
            {sectionError("password") ? (
              <div className="form-error manage-account-message" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{sectionError("password")}</span>
              </div>
            ) : null}
            {success?.section === "password" ? (
              <div className="manage-account-success" role="status">
                <CheckCircle size={15} aria-hidden="true" />
                <span>{success.message}</span>
              </div>
            ) : null}
            <div className="manage-account-actions">
              <button
                type="submit"
                className="btn secondary sm"
                disabled={Boolean(busy)}
              >
                {busy === "password" ? (
                  <Loader size={14} className="manage-account-spin" aria-hidden="true" />
                ) : null}
                Update password
              </button>
            </div>
          </form>
        </section>

        {isOwner ? null : (
          <section className="manage-account-section" aria-label="Delete account">
            <h3>Delete account</h3>
            <p className="manage-account-danger-copy">
              Permanently deletes your account. Folders and documents you created
              are transferred to the workspace owner, and your documents become
              private again. This can't be undone.
            </p>
            <div className="field">
              <label htmlFor={deleteId}>Your password</label>
              <input
                id={deleteId}
                className="input"
                type="password"
                value={deletePassword}
                onChange={clearField(setDeletePassword)}
                autoComplete="current-password"
                maxLength={128}
                disabled={Boolean(busy)}
                aria-invalid={sectionError("delete") ? "true" : undefined}
              />
            </div>
            {sectionError("delete") ? (
              <div className="form-error manage-account-message" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{sectionError("delete")}</span>
              </div>
            ) : null}
            <div className="manage-account-actions">
              <button
                type="button"
                className="btn danger sm"
                onClick={deleteAccount}
                disabled={Boolean(busy)}
              >
                {busy === "delete" ? (
                  <Loader size={14} className="manage-account-spin" aria-hidden="true" />
                ) : null}
                Delete account
              </button>
            </div>
          </section>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={Boolean(busy)}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}