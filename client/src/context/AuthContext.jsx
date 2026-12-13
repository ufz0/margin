import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

const AuthContext = createContext(null);

const DEFAULT_AUTH_CONFIG = { selfSignupEnabled: true, hasUsers: false };

export function AuthProvider({ children }) {
  // undefined = still checking the session, null = signed out, object = signed in
  const [user, setUser] = useState(undefined);
  // The first account of the workspace; it is the only one that cannot be deleted.
  const [isOwner, setIsOwner] = useState(false);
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
        if (cancelled) return;
        setUser(data.user);
        setIsOwner(Boolean(data.isOwner));
      })
      .catch(() => {
        if (!cancelled) {
          setUser(null);
          setIsOwner(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Any 401 from the API means the session expired; return to the sign-in screen.
  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setIsOwner(false);
    };
    window.addEventListener("margin:unauthorized", onUnauthorized);
    return () => window.removeEventListener("margin:unauthorized", onUnauthorized);
  }, []);

  const login = useCallback(async (credentials) => {
    setBusy(true);
    setError(null);
    try {
      const data = await api("/auth/login", { method: "POST", body: credentials });
      setUser(data.user);
      setIsOwner(Boolean(data.isOwner));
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
      setIsOwner(Boolean(data.isOwner));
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
    setIsOwner(false);
    setError(null);
    await loadAuthConfig();
  }, [loadAuthConfig]);

  /** Replaces the signed-in user after a self-service change (e.g. a new username). */
  const updateUser = useCallback((nextUser) => setUser(nextUser), []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(
    () => ({
      user,
      isOwner,
      error,
      busy,
      loading: user === undefined || !configReady,
      authConfig,
      login,
      register,
      logout,
      updateUser,
      clearError,
      refreshAuthConfig: loadAuthConfig,
    }),
    [user, isOwner, error, busy, configReady, authConfig, login, register, logout, updateUser, clearError, loadAuthConfig],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside <AuthProvider>");
  return context;
}
