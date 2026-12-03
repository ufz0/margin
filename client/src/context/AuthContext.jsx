import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

const AuthContext = createContext(null);

const DEFAULT_AUTH_CONFIG = { selfSignupEnabled: true, hasUsers: false };

export function AuthProvider({ children }) {
  // undefined = still checking the session, null = signed out, object = signed in
  const [user, setUser] = useState(undefined);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [authConfig, setAuthConfig] = useState(DEFAULT_AUTH_CONFIG);
  const [configReady, setConfigReady] = useState(false);

  const loadAuthConfig = useCallback(async () => {
    try {
      const data = await api("/auth/config");
      setAuthConfig({
        selfSignupEnabled: data.selfSignupEnabled !== false,
        hasUsers: Boolean(data.hasUsers),
      });
    } catch {
      // The sign-in screen still works with the defaults if this request fails.
      setAuthConfig(DEFAULT_AUTH_CONFIG);
    } finally {
      setConfigReady(true);
    }
  }, []);

  useEffect(() => {
    void loadAuthConfig();
  }, [loadAuthConfig]);

  useEffect(() => {
    let cancelled = false;
    api("/auth/me")
      .then((data) => {
        if (!cancelled) setUser(data.user);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Any 401 from the API means the session expired; return to the sign-in screen.
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener("margin:unauthorized", onUnauthorized);
    return () => window.removeEventListener("margin:unauthorized", onUnauthorized);
  }, []);

  const login = useCallback(async (credentials) => {
    setBusy(true);
    setError(null);
    try {
      const data = await api("/auth/login", { method: "POST", body: credentials });
      setUser(data.user);
      return data.user;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const register = useCallback(async (credentials) => {
    setBusy(true);
    setError(null);
    try {
      const data = await api("/auth/register", { method: "POST", body: credentials });
      setUser(data.user);
      return data.user;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      // The session is being discarded locally either way.
    }
    setUser(null);
    setError(null);
    await loadAuthConfig();
  }, [loadAuthConfig]);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(
    () => ({
      user,
      error,
      busy,
      loading: user === undefined || !configReady,
      authConfig,
      login,
      register,
      logout,
      clearError,
      refreshAuthConfig: loadAuthConfig,
    }),
    [user, error, busy, configReady, authConfig, login, register, logout, clearError, loadAuthConfig],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside <AuthProvider>");
  return context;
}
