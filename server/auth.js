import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { COOKIE_SECURE } from "./config.js";
import { getDb, getSelfSignupEnabled, hashSessionToken, toUser } from "./db.js";
import { HttpError } from "./errors.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { createFailureLimiter } from "./rateLimit.js";

export const SESSION_COOKIE = "margin_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const MAX_LOGIN_USERNAME_LENGTH = 64;
const MAX_LOGIN_PASSWORD_LENGTH = 128;
const loginFailures = createFailureLimiter({
  limit: 10,
  windowMs: 15 * 60 * 1000,
});
const loginAttempts = createFailureLimiter({
  limit: 120,
  windowMs: 60 * 1000,
});
const registrationAttempts = createFailureLimiter({
  limit: 100,
  windowMs: 10 * 60 * 1000,
});
// Generated at startup so the first probe for an unknown username does not
// stand out as slower than later ones.
const dummyCredentials = await hashPassword(
  "margin-dummy-password-for-timing-equalization",
);

function clientAddress(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

async function getDummyCredentials() {
  return dummyCredentials;
}

function loginFailureKey(req, username) {
  const address = clientAddress(req);
  return `${address}:${username.trim().toLowerCase()}`;
}
const USER_COLORS = [
  "#b55432",
  "#4f7a5a",
  "#4f6b9a",
  "#8a5a83",
  "#8a5a10",
  "#b9402f",
  "#3f7f8c",
];

// COOKIE_SECURE=true must always win. The per-request `secure` hint only ever
// adds the flag (e.g. when TLS is terminated by a trusted proxy that reports
// X-Forwarded-Proto); it can never switch it off, because behind a plain-HTTP
// hop such as the bundled nginx that header reads "http" even for HTTPS clients.
function cookieOptions(secure = false) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: COOKIE_SECURE || Boolean(secure),
    path: "/",
  };
}

export function parseCookieHeader(header) {
  const cookies = Object.create(null);
  if (typeof header !== "string" || header.length === 0) return cookies;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    let value = part.slice(separator + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value if it was not valid percent-encoding.
    }
    cookies[name] = value;
  }
  return cookies;
}

export function readSessionToken(req) {
  const fromParser = req.cookies?.[SESSION_COOKIE];
  if (typeof fromParser === "string" && fromParser.length > 0) return fromParser;
  const token = parseCookieHeader(req.headers?.cookie)[SESSION_COOKIE];
  return typeof token === "string" && token.length > 0 ? token : null;
}

export function getUserForSession(token) {
  if (typeof token !== "string" || token.length === 0) return null;

  const row = getDb()
    .prepare(
      `SELECT u.id, u.username, u.color, u.is_admin, u.is_disabled, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`,
    )
    .get(hashSessionToken(token));

  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    getDb().prepare("DELETE FROM sessions WHERE token = ?").run(hashSessionToken(token));
    return null;
  }
  if (row.is_disabled) {
    getDb().prepare("DELETE FROM sessions WHERE user_id = ?").run(row.id);
    return null;
  }
  return toUser(row);
}

export function createSession(userId) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  getDb()
    .prepare(
      "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
    .run(hashSessionToken(token), userId, now, now + SESSION_TTL_MS);
  // Only the digest is persisted; the raw token exists solely in the cookie.
  return token;
}

export function deleteSession(token) {
  if (!token) return;
  getDb().prepare("DELETE FROM sessions WHERE token = ?").run(hashSessionToken(token));
}

function setSessionCookie(res, token, secure = false) {
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(secure),
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(res, secure = false) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(secure));
}

export function attachUser(req, _res, next) {
  const token = readSessionToken(req);
  if (token) {
    const user = getUserForSession(token);
    if (user) {
      req.user = user;
      req.sessionToken = token;
    }
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  if (!req.user.isAdmin) {
    res.status(403).json({ error: "Admin access required." });
    return;
  }
  next();
}

export function authenticateUpgrade(request) {
  const token = parseCookieHeader(request.headers?.cookie)[SESSION_COOKIE];
  const user = getUserForSession(token);
  return user ? { user, token } : null;
}

export function validateUsername(value) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Username is required.");
  }
  const username = value.trim();
  if (username.length < 2 || username.length > 32 || !USERNAME_PATTERN.test(username)) {
    throw new HttpError(
      400,
      "Username must be 2–32 characters and use only letters, numbers, dots, dashes, or underscores.",
    );
  }
  return username;
}

export function validateNewPassword(value) {
  if (typeof value !== "string" || value.length < 8 || value.length > 128) {
    throw new HttpError(400, "Password must be 8–128 characters.");
  }
  return value;
}

export function pickUserColor() {
  return USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
}

export const authRouter = Router();

authRouter.get("/config", (_req, res) => {
  const db = getDb();
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM users").get();
  res.json({
    selfSignupEnabled: getSelfSignupEnabled(db),
    hasUsers: count > 0,
  });
});

authRouter.post("/register", async (req, res) => {
  const username = validateUsername(req.body?.username);
  const password = validateNewPassword(req.body?.password);
  const address = clientAddress(req);
  if (registrationAttempts.isBlocked(address)) {
    throw new HttpError(429, "Too many sign-up attempts. Try again later.");
  }
  registrationAttempts.recordFailure(address);

  const db = getDb();
  const { count: existingUsers } = db
    .prepare("SELECT COUNT(*) AS count FROM users")
    .get();

  // Refuse closed sign-ups before spending scrypt CPU on the password.
  if (existingUsers > 0 && !getSelfSignupEnabled(db)) {
    throw new HttpError(403, "Self sign-up is disabled. Ask an admin to create your account.");
  }

  const { salt, hash } = await hashPassword(password);
  const user = {
    id: randomUUID(),
    username,
    color: pickUserColor(),
    isAdmin: false,
    disabled: false,
    createdAt: Date.now(),
  };

  // The first account bootstraps the workspace and becomes its administrator.
  // The transaction makes that decision safe when registrations race.
  db.exec("BEGIN IMMEDIATE");
  try {
    const { count } = db.prepare("SELECT COUNT(*) AS count FROM users").get();
    if (count > 0 && !getSelfSignupEnabled(db)) {
      throw new HttpError(403, "Self sign-up is disabled. Ask an admin to create your account.");
    }

    user.isAdmin = count === 0;
    db.prepare(
      `INSERT INTO users
         (id, username, username_lower, password_salt, password_hash, color, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      user.id,
      user.username,
      user.username.toLowerCase(),
      salt,
      hash,
      user.color,
      user.isAdmin ? 1 : 0,
      user.createdAt,
    );
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already have been rolled back by SQLite.
    }
    if (error instanceof HttpError) throw error;
    if (/UNIQUE constraint failed/i.test(error.message)) {
      throw new HttpError(409, "That username is already taken.");
    }
    throw error;
  }

  setSessionCookie(res, createSession(user.id), req.secure);
  res.status(201).json({ user });
});

authRouter.post("/login", async (req, res) => {
  const rawUsername = req.body?.username;
  const password = req.body?.password;
  if (
    typeof rawUsername !== "string" ||
    rawUsername.trim() === "" ||
    rawUsername.trim().length > MAX_LOGIN_USERNAME_LENGTH ||
    typeof password !== "string" ||
    password.length > MAX_LOGIN_PASSWORD_LENGTH
  ) {
    throw new HttpError(400, "Enter your username and password.");
  }

  const failureKey = loginFailureKey(req, rawUsername);
  const address = clientAddress(req);
  if (loginAttempts.isBlocked(address)) {
    throw new HttpError(
      429,
      "Too many sign-in attempts. Wait a few minutes and try again.",
    );
  }
  loginAttempts.recordFailure(address);
  if (loginFailures.isBlocked(failureKey)) {
    throw new HttpError(
      429,
      "Too many sign-in attempts. Wait a few minutes and try again.",
    );
  }

  const row = getDb()
    .prepare(
      `SELECT id, username, username_lower, password_salt, password_hash, color, is_admin, is_disabled, created_at
       FROM users WHERE username_lower = ?`,
    )
    .get(rawUsername.trim().toLowerCase());

  // Verify against a dummy hash for unknown accounts so response timing does
  // not reveal whether a username exists.
  const credentials = row ?? (await getDummyCredentials());
  const passwordValid = await verifyPassword(
    password,
    credentials.password_salt ?? credentials.salt,
    credentials.password_hash ?? credentials.hash,
  );

  if (!row || !passwordValid) {
    loginFailures.recordFailure(failureKey);
    throw new HttpError(401, "Incorrect username or password.");
  }
  if (row.is_disabled) {
    loginFailures.recordFailure(failureKey);
    throw new HttpError(403, "This account has been disabled. Ask an administrator for help.");
  }

  loginFailures.clear(failureKey);
  const user = toUser(row);
  setSessionCookie(res, createSession(user.id), req.secure);
  res.json({ user });
});

authRouter.post("/logout", requireAuth, async (req, res) => {
  deleteSession(req.sessionToken);
  clearSessionCookie(res, req.secure);
  try {
    // Imported lazily to avoid module cycles between auth, collaboration and events.
    const { closeSessionConnections } = await import("./collab.js");
    closeSessionConnections(req.sessionToken, "Signed out");
    const { closeEventStreams } = await import("./events.js");
    closeEventStreams({ token: req.sessionToken });
  } catch (error) {
    console.error(`[auth] Could not close live connections: ${error.message}`);
  }
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});
