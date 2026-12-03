import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Eye,
  FileText,
  Folder,
  LogoMark,
  Moon,
  Sun,
  Users,
} from "../components/Icons.jsx";
import "./auth.css";

const DEMO_ACCOUNTS = [
  { username: "alice", password: "margin1234" },
  { username: "bob", password: "margin1234" },
];

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

function validateFields({ username, password, confirm }, formMode) {
  const errors = {};
  const name = username.trim();

  if (!name) {
    errors.username = "Enter your username.";
  } else if (name.length < 2) {
    errors.username = "Use at least 2 characters.";
  } else if (name.length > 32) {
    errors.username = "Use 32 characters or fewer.";
  } else if (!USERNAME_PATTERN.test(name)) {
    errors.username = "Use only letters, numbers, periods, underscores, or hyphens.";
  }

  if (!password) {
    errors.password = "Enter your password.";
  } else if (password.length < 8) {
    errors.password = "Use at least 8 characters.";
  } else if (password.length > 128) {
    errors.password = "Use 128 characters or fewer.";
  }

  if (formMode === "register") {
    if (!confirm) {
      errors.confirm = "Confirm your password.";
    } else if (confirm !== password) {
      errors.confirm = "Passwords don't match.";
    }
  }

  return errors;
}

export default function AuthPage({
  mode,
  onLogin,
  onRegister,
  busy = false,
  error = null,
  onClearError,
  theme = "light",
  onToggleTheme,
}) {
  const initialMode = mode === "register" ? "register" : "login";
  const [formMode, setFormMode] = useState(initialMode);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [focusTarget, setFocusTarget] = useState(null);

  const formModeRef = useRef(initialMode);
  const previousModeProp = useRef(mode);
  const usernameRef = useRef(null);
  const passwordRef = useRef(null);
  const confirmRef = useRef(null);
  const submitRef = useRef(null);
  const loginTabRef = useRef(null);
  const registerTabRef = useRef(null);

  const isLogin = formMode === "login";
  const errors = validateFields({ username, password, confirm }, formMode);

  const usernameError = touched.username || submitted ? errors.username : undefined;
  const passwordError = touched.password || submitted ? errors.password : undefined;
  const confirmError = touched.confirm || submitted ? errors.confirm : undefined;

  const usernameHint = isLogin
    ? ""
    : "2 to 32 characters. Letters, numbers, periods, underscores, and hyphens.";
  const passwordHint = isLogin ? "" : "Use at least 8 characters.";

  const usernameDescribedBy = usernameError
    ? "auth-username-error"
    : usernameHint
      ? "auth-username-hint"
      : undefined;
  const passwordDescribedBy = passwordError
    ? "auth-password-error"
    : passwordHint
      ? "auth-password-hint"
      : undefined;

  const clearServerError = () => {
    if (error) onClearError?.();
  };

  const resetValidation = () => {
    setTouched({});
    setSubmitted(false);
  };

  const changeMode = (next) => {
    if (next === formModeRef.current) return;
    formModeRef.current = next;
    setFormMode(next);
    setPassword("");
    setConfirm("");
    setShowPassword(false);
    resetValidation();
    if (error) onClearError?.();
  };

  // The mode prop is an initial value; if the parent changes it, follow along
  // without discarding whatever the person has typed as their username.
  useEffect(() => {
    if (mode !== "login" && mode !== "register") return;
    if (previousModeProp.current === mode) return;
    previousModeProp.current = mode;
    formModeRef.current = mode;
    setFormMode(mode);
    setPassword("");
    setConfirm("");
    setShowPassword(false);
    setTouched({});
    setSubmitted(false);
    onClearError?.();
  }, [mode, onClearError]);

  // Focus after the new error text (and its aria-describedby target) is rendered.
  useEffect(() => {
    if (!focusTarget) return;
    const refs = {
      username: usernameRef,
      password: passwordRef,
      confirm: confirmRef,
      submit: submitRef,
    };
    refs[focusTarget]?.current?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const handleUsernameChange = (event) => {
    setUsername(event.target.value);
    clearServerError();
  };

  const handlePasswordChange = (event) => {
    setPassword(event.target.value);
    clearServerError();
  };

  const handleConfirmChange = (event) => {
    setConfirm(event.target.value);
    clearServerError();
  };

  const markTouched = (field) => {
    setTouched((current) => (current[field] ? current : { ...current, [field]: true }));
  };

  const handleTabKeyDown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();

    let next;
    if (event.key === "Home") next = "login";
    else if (event.key === "End") next = "register";
    else next = formModeRef.current === "login" ? "register" : "login";

    changeMode(next);
    const target = next === "login" ? loginTabRef : registerTabRef;
    target.current?.focus();
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (busy) return;

    setSubmitted(true);

    const nextErrors = validateFields({ username, password, confirm }, formMode);
    const order = isLogin ? ["username", "password"] : ["username", "password", "confirm"];
    const firstInvalid = order.find((field) => nextErrors[field]);

    if (firstInvalid) {
      setFocusTarget(firstInvalid);
      return;
    }

    const payload = { username: username.trim(), password };
    try {
      const result = isLogin ? onLogin?.(payload) : onRegister?.(payload);
      if (result && typeof result.catch === "function") {
        // The parent owns the error state and surfaces failures through `error`.
        result.catch(() => {});
      }
    } catch {
      // A synchronous callback failure is also reported through `error`.
    }
  };

  const fillDemoAccount = (account) => {
    if (busy) return;

    if (formModeRef.current !== "login") {
      formModeRef.current = "login";
      setFormMode("login");
      setConfirm("");
      setShowPassword(false);
    }

    setUsername(account.username);
    setPassword(account.password);
    resetValidation();
    if (error) onClearError?.();
    setFocusTarget("submit");
  };

  return (
    <div className="auth-page">
      <section className="auth-brand-panel" aria-labelledby="auth-brand-title">
        <div className="auth-brand-inner">
          <div className="auth-brand">
            <LogoMark size={30} />
            <span className="auth-brand-name">Margin</span>
          </div>

          <div className="auth-brand-content">
            <p className="auth-brand-title" id="auth-brand-title">
              Write together,
              <br />
              without the noise.
            </p>
            <p className="auth-brand-copy">
              Margin is a shared markdown workspace for small teams. Draft, edit, and read
              side by side, with every note in one calm place.
            </p>

            <div className="auth-mock" aria-hidden="true">
              <div className="auth-mock-bar">
                <span className="auth-mock-file">
                  <FileText size={13} />
                  launch-notes.md
                </span>
                <span className="auth-mock-presence">
                  <span className="auth-mock-dot" />
                  2 online
                </span>
              </div>
              <div className="auth-mock-body">
                <p className="auth-mock-line">
                  <span className="auth-mock-token">#</span>{" "}
                  <span className="auth-mock-heading">Launch notes</span>
                </p>
                <p className="auth-mock-line" aria-hidden="true">
                  &nbsp;
                </p>
                <p className="auth-mock-line">
                  A shared place for the
                  <span className="auth-mock-cursor">
                    <span className="auth-mock-cursor-label">alice</span>
                  </span>
                </p>
                <p className="auth-mock-line">small things worth keeping.</p>
              </div>
            </div>

            <ul className="auth-features">
              <li className="auth-feature">
                <span className="auth-feature-icon">
                  <Users size={18} />
                </span>
                <span>
                  <span className="auth-feature-title">Live cursors</span>
                  <span className="auth-feature-copy">
                    See who is typing, with names and colors that follow them.
                  </span>
                </span>
              </li>
              <li className="auth-feature">
                <span className="auth-feature-icon">
                  <Folder size={18} />
                </span>
                <span>
                  <span className="auth-feature-title">Folders for everything</span>
                  <span className="auth-feature-copy">
                    Drafts, meeting notes, and specs live in one shared tree.
                  </span>
                </span>
              </li>
              <li className="auth-feature">
                <span className="auth-feature-icon">
                  <FileText size={18} />
                </span>
                <span>
                  <span className="auth-feature-title">Markdown, kept quiet</span>
                  <span className="auth-feature-copy">
                    Markdown renders as you type. Click a line to edit the source.
                  </span>
                </span>
              </li>
            </ul>
          </div>

          <p className="auth-brand-foot">A shared workspace for small teams.</p>
        </div>
      </section>

      <main className="auth-form-panel" aria-labelledby="auth-title">
        <header className="auth-form-header">
          <div className="auth-mobile-brand">
            <LogoMark size={26} />
            <span>Margin</span>
          </div>
          <button
            type="button"
            className="icon-btn auth-theme-toggle"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </header>

        <div className="auth-form-wrap">
          <div className="auth-tabs" role="tablist" aria-label="Account access">
            <button
              ref={loginTabRef}
              type="button"
              role="tab"
              id="auth-tab-login"
              className="auth-tab"
              aria-selected={isLogin}
              aria-controls="auth-form"
              tabIndex={isLogin ? 0 : -1}
              onClick={() => changeMode("login")}
              onKeyDown={handleTabKeyDown}
              disabled={busy}
            >
              Sign in
            </button>
            <button
              ref={registerTabRef}
              type="button"
              role="tab"
              id="auth-tab-register"
              className="auth-tab"
              aria-selected={!isLogin}
              aria-controls="auth-form"
              tabIndex={isLogin ? -1 : 0}
              onClick={() => changeMode("register")}
              onKeyDown={handleTabKeyDown}
              disabled={busy}
            >
              Create account
            </button>
          </div>

          <h1 className="auth-title" id="auth-title">
            {isLogin ? "Welcome back" : "Create your account"}
          </h1>
          <p className="auth-subtitle">
            {isLogin
              ? "Sign in to pick up your team's documents where you left off."
              : "Choose a username and password. You'll join the shared workspace right away."}
          </p>

          <form
            className="auth-form"
            id="auth-form"
            onSubmit={handleSubmit}
            noValidate
            aria-busy={busy}
          >
            <div className="auth-fields">
              <div className="field">
                <label htmlFor="auth-username">Username</label>
                <input
                  ref={usernameRef}
                  id="auth-username"
                  name="username"
                  className="input"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  minLength={2}
                  maxLength={32}
                  pattern="[A-Za-z0-9._-]+"
                  value={username}
                  onChange={handleUsernameChange}
                  onBlur={() => markTouched("username")}
                  aria-invalid={usernameError ? "true" : undefined}
                  aria-describedby={usernameDescribedBy}
                  disabled={busy}
                  required
                />
                {usernameError ? (
                  <p className="auth-field-error" id="auth-username-error">
                    {usernameError}
                  </p>
                ) : usernameHint ? (
                  <p className="hint" id="auth-username-hint">
                    {usernameHint}
                  </p>
                ) : null}
              </div>

              <div className="field">
                <label htmlFor="auth-password">Password</label>
                <div className="auth-input-wrap">
                  <input
                    ref={passwordRef}
                    id="auth-password"
                    name="password"
                    className="input auth-password-input"
                    type={showPassword ? "text" : "password"}
                    autoComplete={isLogin ? "current-password" : "new-password"}
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={handlePasswordChange}
                    onBlur={() => markTouched("password")}
                    aria-invalid={passwordError ? "true" : undefined}
                    aria-describedby={passwordDescribedBy}
                    disabled={busy}
                    required
                  />
                  <button
                    type="button"
                    className="icon-btn sm auth-password-toggle"
                    onClick={() => setShowPassword((current) => !current)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    aria-controls="auth-password"
                    disabled={busy}
                  >
                    <Eye size={17} />
                  </button>
                </div>
                {passwordError ? (
                  <p className="auth-field-error" id="auth-password-error">
                    {passwordError}
                  </p>
                ) : passwordHint ? (
                  <p className="hint" id="auth-password-hint">
                    {passwordHint}
                  </p>
                ) : null}
              </div>

              {!isLogin ? (
                <div className="field">
                  <label htmlFor="auth-confirm-password">Confirm password</label>
                  <input
                    ref={confirmRef}
                    id="auth-confirm-password"
                    name="confirmPassword"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    value={confirm}
                    onChange={handleConfirmChange}
                    onBlur={() => markTouched("confirm")}
                    aria-invalid={confirmError ? "true" : undefined}
                    aria-describedby={confirmError ? "auth-confirm-password-error" : undefined}
                    disabled={busy}
                    required
                  />
                  {confirmError ? (
                    <p className="auth-field-error" id="auth-confirm-password-error">
                      {confirmError}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {error ? (
              <div className="form-error auth-form-error" role="alert">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            ) : null}

            <button
              ref={submitRef}
              type="submit"
              className="btn primary block auth-submit"
              disabled={busy}
            >
              {busy ? <span className="auth-spinner" aria-hidden="true" /> : null}
              {busy
                ? isLogin
                  ? "Signing in…"
                  : "Creating account…"
                : isLogin
                  ? "Sign in"
                  : "Create account"}
            </button>
          </form>

          <section className="auth-demo" aria-labelledby="auth-demo-title">
            <p className="auth-demo-title" id="auth-demo-title">
              Want to look around? Use the demo workspace.
            </p>
            <p className="auth-demo-copy">
              Documents are shared. Sign in as alice in one browser and bob in another to see
              live editing.
            </p>
            <div className="auth-demo-accounts">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.username}
                  type="button"
                  className="auth-demo-account"
                  onClick={() => fillDemoAccount(account)}
                  aria-label={`Fill in the ${account.username} demo account, password ${account.password}`}
                  disabled={busy}
                >
                  <span className="auth-demo-account-name">{account.username}</span>
                  <span className="auth-demo-account-pass">{account.password}</span>
                  <span className="auth-demo-account-action">Fill</span>
                </button>
              ))}
            </div>
          </section>

          <p className="auth-legal">By continuing you agree to keep things kind.</p>
        </div>
      </main>
    </div>
  );
}
