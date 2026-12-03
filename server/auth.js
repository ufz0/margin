import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { COOKIE_SECURE } from "./config.js";
import { getDb, getSelfSignupEnabled, toUser } from "./db.js";
import { HttpError } from "./errors.js";
import { hashPassword, verifyPassword } from "./passwords.js";

export const SESSION_COOKIE = "margin_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const USER_COLORS = [
  "#b55432",
  "#4f7a5a",
  "#4f6b9a",
  "#8a5a83",
  "#8a5a10",
  "#b9402f",
  "#3f7f8c",
];

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: COOKIE_SECURE,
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
    .get(token);

  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    getDb().prepare("DELETE FROM sessions WHERE token = ?").run(token);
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
    .run(token, userId, now, now + SESSION_TTL_MS);
  return token;
}

export function deleteSession(token) {
  if (!token) return;
  getDb().prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(),
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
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
  return getUserForSession(token);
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
  const { salt, hash } = await hashPassword(password);
  const db = getDb();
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

  setSessionCookie(res, createSession(user.id));
  res.status(201).json({ user });
});

authRouter.post("/login", async (req, res) => {
  const rawUsername = req.body?.username;
  const password = req.body?.password;
  if (typeof rawUsername !== "string" || rawUsername.trim() === "" || typeof password !== "string") {
    throw new HttpError(400, "Enter your username and password.");
  }

  const row = getDb()
    .prepare(
      `SELECT id, username, username_lower, password_salt, password_hash, color, is_admin, is_disabled, created_at
       FROM users WHERE username_lower = ?`,
    )
    .get(rawUsername.trim().toLowerCase());

  if (!row || !(await verifyPassword(password, row.password_salt, row.password_hash))) {
    throw new HttpError(401, "Incorrect username or password.");
  }
  if (row.is_disabled) {
    throw new HttpError(403, "This account has been disabled. Ask an administrator for help.");
  }

  const user = toUser(row);
  setSessionCookie(res, createSession(user.id));
  res.json({ user });
});

authRouter.post("/logout", requireAuth, (req, res) => {
  deleteSession(req.sessionToken);
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});
