import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import AdminMemberDialog from "./AdminMemberDialog.jsx";
import UserAvatar from "../components/UserAvatar.jsx";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle,
  ChevronRight,
  Loader,
  PanelLeft,
  Plus,
  Shield,
  Users,
} from "../components/Icons.jsx";
import "./admin.css";

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

function validateAccount({ username, password, confirm }) {
  const errors = {};
  const name = username.trim();
  if (!name) errors.username = "Enter a username.";
  else if (name.length < 2) errors.username = "Use at least 2 characters.";
  else if (name.length > 32) errors.username = "Use 32 characters or fewer.";
  else if (!USERNAME_PATTERN.test(name)) {
    errors.username = "Use only letters, numbers, periods, underscores, or hyphens.";
  }

  if (!password) errors.password = "Enter a password.";
  else if (password.length < 8) errors.password = "Use at least 8 characters.";
  else if (password.length > 128) errors.password = "Use 128 characters or fewer.";

  if (!confirm) errors.confirm = "Confirm the password.";
  else if (confirm !== password) errors.confirm = "Passwords don't match.";

  return errors;
}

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

export default function AdminSettings({ user, onClose, sidebarOpen, onToggleSidebar }) {
  const [settings, setSettings] = useState(null);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [savingAccess, setSavingAccess] = useState(false);
  const [accessError, setAccessError] = useState(null);

  const [form, setForm] = useState({ username: "", password: "", confirm: "" });
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [created, setCreated] = useState(null);
  const [selectedMember, setSelectedMember] = useState(null);

  const errors = useMemo(() => validateAccount(form), [form]);
  const usernameError = touched.username || submitted ? errors.username : undefined;
  const passwordError = touched.password || submitted ? errors.password : undefined;
  const confirmError = touched.confirm || submitted ? errors.confirm : undefined;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [settingsData, usersData] = await Promise.all([
        api("/admin/settings"),
        api("/admin/users"),
      ]);
      setSettings(settingsData);
      setUsers(usersData.users ?? []);
    } catch (error) {
      setLoadError(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSignup = async () => {
    if (!settings || savingAccess) return;
    setSavingAccess(true);
    setAccessError(null);
    try {
      const data = await api("/admin/settings", {
        method: "PATCH",
        body: { selfSignupEnabled: !settings.selfSignupEnabled },
      });
      setSettings(data);
    } catch (error) {
      setAccessError(error.message);
    } finally {
      setSavingAccess(false);
    }
  };

  const updateField = (field) => (event) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
    setCreated(null);
    if (createError) setCreateError(null);
  };

  const createAccount = async (event) => {
    event.preventDefault();
    if (creating) return;
    setSubmitted(true);

    const firstInvalid = ["username", "password", "confirm"].find((field) => errors[field]);
    if (firstInvalid) return;

    setCreating(true);
    setCreateError(null);
    try {
      const data = await api("/admin/users", {
        method: "POST",
        body: { username: form.username.trim(), password: form.password },
      });
      setUsers((current) => [...current, data.user]);
      setCreated(data.user);
      setForm({ username: "", password: "", confirm: "" });
      setTouched({});
      setSubmitted(false);
    } catch (error) {
      setCreateError(error.message);
    } finally {
      setCreating(false);
    }
  };

  const updateMember = useCallback((updated) => {
    setUsers((current) =>
      current.map((member) => (member.id === updated.id ? updated : member)),
    );
    setSelectedMember((current) => (current?.id === updated.id ? updated : current));
  }, []);

  const removeMember = useCallback((removed) => {
    setUsers((current) => current.filter((member) => member.id !== removed.id));
    setSelectedMember(null);
  }, []);

  return (
    <div className="admin-page">
      <header className="admin-topbar">
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
        >
          <PanelLeft size={18} />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to workspace">
          <ArrowLeft size={18} />
        </button>
        <div className="admin-topbar-text">
          <span className="admin-kicker">Administration</span>
          <h1>Admin settings</h1>
        </div>
        <span className="badge accent admin-you">
          <Shield size={12} aria-hidden="true" />
          {user.username}
        </span>
      </header>

      <div className="admin-scroll">
        <div className="admin-content">
          <p className="admin-intro">
            Control how people join this workspace and create accounts on their behalf.
          </p>

          {loadError ? (
            <div className="admin-load-error">
              <AlertCircle size={18} />
              <div>
                <p>{loadError}</p>
                <button type="button" className="btn secondary sm" onClick={() => load()}>
                  Try again
                </button>
              </div>
            </div>
          ) : loading ? (
            <div className="admin-loading">
              <span className="spinner" aria-label="Loading admin settings" />
            </div>
          ) : (
            <>
              <section className="admin-card" aria-labelledby="admin-access-title">
                <div className="admin-card-head">
                  <div>
                    <h2 id="admin-access-title">Access</h2>
                    <p>Decide whether people can create their own accounts.</p>
                  </div>
                </div>

                <div className="admin-setting-row">
                  <div>
                    <h3>Allow self-signup</h3>
                    <p>
                      When this is off, only administrators can create accounts. Existing accounts
                      can still sign in.
                    </p>
                  </div>
                  <div className="admin-switch-wrap">
                    <button
                      type="button"
                      role="switch"
                      className="admin-switch"
                      aria-checked={settings.selfSignupEnabled}
                      aria-label="Allow self-signup"
                      onClick={toggleSignup}
                      disabled={savingAccess}
                    >
                      <span className="admin-switch-thumb" />
                    </button>
                    <span className="admin-switch-state" aria-hidden="true">
                      {settings.selfSignupEnabled ? "On" : "Off"}
                    </span>
                  </div>
                </div>
                {accessError ? (
                  <div className="form-error" role="alert">
                    <AlertCircle size={15} />
                    <span>{accessError}</span>
                  </div>
                ) : null}
              </section>

              <section className="admin-card" aria-labelledby="admin-create-title">
                <div className="admin-card-head">
                  <div>
                    <h2 id="admin-create-title">Create an account</h2>
                    <p>Invite someone by setting their username and a temporary password.</p>
                  </div>
                </div>

                <form className="admin-form" onSubmit={createAccount} noValidate>
                  <div className="field">
                    <label htmlFor="admin-new-username">Username</label>
                    <input
                      id="admin-new-username"
                      className="input"
                      type="text"
                      value={form.username}
                      onChange={updateField("username")}
                      onBlur={() => setTouched((current) => ({ ...current, username: true }))}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      maxLength={32}
                      aria-invalid={usernameError ? "true" : undefined}
                      aria-describedby={usernameError ? "admin-new-username-error" : undefined}
                      disabled={creating}
                    />
                    {usernameError ? (
                      <p className="admin-field-error" id="admin-new-username-error">
                        {usernameError}
                      </p>
                    ) : null}
                  </div>

                  <div className="field">
                    <label htmlFor="admin-new-password">Temporary password</label>
                    <input
                      id="admin-new-password"
                      className="input"
                      type="password"
                      value={form.password}
                      onChange={updateField("password")}
                      onBlur={() => setTouched((current) => ({ ...current, password: true }))}
                      autoComplete="new-password"
                      maxLength={128}
                      aria-invalid={passwordError ? "true" : undefined}
                      aria-describedby={passwordError ? "admin-new-password-error" : undefined}
                      disabled={creating}
                    />
                    {passwordError ? (
                      <p className="admin-field-error" id="admin-new-password-error">
                        {passwordError}
                      </p>
                    ) : (
                      <p className="hint">At least 8 characters. Share it with them privately.</p>
                    )}
                  </div>

                  <div className="field">
                    <label htmlFor="admin-confirm-password">Confirm password</label>
                    <input
                      id="admin-confirm-password"
                      className="input"
                      type="password"
                      value={form.confirm}
                      onChange={updateField("confirm")}
                      onBlur={() => setTouched((current) => ({ ...current, confirm: true }))}
                      autoComplete="new-password"
                      maxLength={128}
                      aria-invalid={confirmError ? "true" : undefined}
                      aria-describedby={confirmError ? "admin-confirm-password-error" : undefined}
                      disabled={creating}
                    />
                    {confirmError ? (
                      <p className="admin-field-error" id="admin-confirm-password-error">
                        {confirmError}
                      </p>
                    ) : null}
                  </div>

                  {createError ? (
                    <div className="form-error" role="alert">
                      <AlertCircle size={15} />
                      <span>{createError}</span>
                    </div>
                  ) : null}

                  {created ? (
                    <div className="admin-success" role="status">
                      <CheckCircle size={16} />
                      <span>
                        Account for <strong>{created.username}</strong> created. They can sign in
                        now.
                      </span>
                    </div>
                  ) : null}

                  <div className="admin-form-actions">
                    <button type="submit" className="btn primary" disabled={creating}>
                      {creating ? <Loader size={15} className="admin-spin" /> : <Plus size={15} />}
                      {creating ? "Creating…" : "Create account"}
                    </button>
                  </div>
                </form>
              </section>

              <section className="admin-card" aria-labelledby="admin-members-title">
                <div className="admin-card-head admin-members-head">
                  <div>
                    <h2 id="admin-members-title">Members</h2>
                    <p>Everyone who can open this workspace. Select a member to manage them.</p>
                  </div>
                  <span className="badge">
                    <Users size={12} aria-hidden="true" />
                    {users.length}
                  </span>
                </div>

                <ul className="admin-member-list">
                  {users.map((member) => (
                    <li key={member.id}>
                      <button
                        type="button"
                        className={`admin-member admin-member-button${
                          member.disabled ? " is-disabled" : ""
                        }`}
                        onClick={() => setSelectedMember(member)}
                        aria-label={`Manage ${member.username}`}
                      >
                        <UserAvatar
                          user={member}
                          size="sm"
                          initials={initialsFor(member.username)}
                        />
                        <span className="admin-member-name truncate">
                          {member.username}
                          {member.id === user.id ? (
                            <span className="admin-member-you">You</span>
                          ) : null}
                        </span>
                        {member.isAdmin ? (
                          <span className="badge accent">Admin</span>
                        ) : null}
                        {member.disabled ? (
                          <span className="badge admin-member-disabled-badge">Disabled</span>
                        ) : null}
                        <span className="admin-member-date">
                          Joined {formatDate(member.createdAt)}
                        </span>
                        <ChevronRight size={15} className="admin-member-chevron" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </div>

      {selectedMember ? (
        <AdminMemberDialog
          key={selectedMember.id}
          member={selectedMember}
          currentUser={user}
          onClose={() => setSelectedMember(null)}
          onUpdated={updateMember}
          onDeleted={removeMember}
        />
      ) : null}
    </div>
  );
}
