import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { AlertCircle, LogoMark } from "../components/Icons.jsx";
import "./auth.css";

function validate({ current, next, confirm }) {
  if (!current) return "Enter the temporary password you signed in with.";
  if (!next) return "Enter a new password.";
  if (next.length < 8) return "Use at least 8 characters.";
  if (next.length > 128) return "Use 128 characters or fewer.";
  if (next !== confirm) return "Passwords don't match.";
  if (next === current) return "Choose a password different from the temporary one.";
  return "";
}

/**
 * The first screen an account created by an administrator sees. The account
 * still runs on its temporary password, so the workspace stays closed until
 * the password belongs to the account owner. The server enforces the same
 * rule; this page is the friendly path through it.
 */
export default function PasswordSetupPage({ user, onComplete, onSignOut }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const headingId = useId();
  const descriptionId = useId();
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();
  const firstFieldRef = useRef(null);

  useEffect(() => {
    firstFieldRef.current?.focus();
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    const problem = validate({ current, next, confirm });
    if (problem) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError("");
    try {
      const data = await api("/auth/password", {
        method: "POST",
        body: { currentPassword: current, newPassword: next },
      });
      onComplete(data.user);
    } catch (submitError) {
      setError(submitError?.message || "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  const change = (setter) => (event) => {
    setter(event.target.value);
    if (error) setError("");
  };

  return (
    <div className="pwd-setup-page">
      <main
        className="pwd-setup-card"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
      >
        <LogoMark size={30} />
        <h1 className="pwd-setup-title" id={headingId}>
          Choose a new password
        </h1>
        <p className="pwd-setup-copy" id={descriptionId}>
          An administrator created your account with a temporary password. Set
          your own to open the workspace — you will use it from now on.
        </p>
        {user?.username ? (
          <p className="pwd-setup-identity">Signed in as {user.username}</p>
        ) : null}

        <form
          className="pwd-setup-form"
          onSubmit={handleSubmit}
          noValidate
          aria-busy={busy || undefined}
        >
          <div className="field">
            <label htmlFor={currentId}>Temporary password</label>
            <input
              id={currentId}
              ref={firstFieldRef}
              className="input"
              type="password"
              value={current}
              onChange={change(setCurrent)}
              autoComplete="current-password"
              maxLength={128}
              disabled={busy}
              required
            />
          </div>
          <div className="field">
            <label htmlFor={nextId}>New password</label>
            <input
              id={nextId}
              className="input"
              type="password"
              value={next}
              onChange={change(setNext)}
              autoComplete="new-password"
              maxLength={128}
              disabled={busy}
              required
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
              onChange={change(setConfirm)}
              autoComplete="new-password"
              maxLength={128}
              disabled={busy}
              required
            />
          </div>

          {error ? (
            <div className="form-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <button type="submit" className="btn primary block" disabled={busy}>
            {busy ? (
              <>
                <span className="auth-spinner" aria-hidden="true" />
                Setting password…
              </>
            ) : (
              "Set password and continue"
            )}
          </button>
        </form>

        <button
          type="button"
          className="btn ghost pwd-setup-signout"
          onClick={onSignOut}
          disabled={busy}
        >
          Sign out
        </button>
      </main>
    </div>
  );
}