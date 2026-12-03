import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  pickUserColor,
  requireAdmin,
  requireAuth,
  validateNewPassword,
  validateUsername,
} from "./auth.js";
import {
  getDb,
  getSelfSignupEnabled,
  setSelfSignupEnabled,
  toUser,
} from "./db.js";
import { HttpError } from "./errors.js";
import { hashPassword } from "./passwords.js";

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

function listUsers(db) {
  return db
    .prepare(
      `SELECT id, username, color, is_admin, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);
}

adminRouter.get("/settings", (_req, res) => {
  res.json({ selfSignupEnabled: getSelfSignupEnabled() });
});

adminRouter.patch("/settings", (req, res) => {
  const enabled = req.body?.selfSignupEnabled;
  if (typeof enabled !== "boolean") {
    throw new HttpError(400, "selfSignupEnabled must be true or false.");
  }
  setSelfSignupEnabled(enabled);
  res.json({ selfSignupEnabled: getSelfSignupEnabled() });
});

adminRouter.get("/users", (_req, res) => {
  res.json({ users: listUsers(getDb()) });
});

adminRouter.post("/users", async (req, res) => {
  const username = validateUsername(req.body?.username);
  const password = validateNewPassword(req.body?.password);
  const { salt, hash } = await hashPassword(password);
  const db = getDb();
  const user = {
    id: randomUUID(),
    username,
    color: pickUserColor(),
    isAdmin: false,
    createdAt: Date.now(),
  };

  try {
    db.prepare(
      `INSERT INTO users
         (id, username, username_lower, password_salt, password_hash, color, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      user.id,
      user.username,
      user.username.toLowerCase(),
      salt,
      hash,
      user.color,
      user.createdAt,
    );
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error.message)) {
      throw new HttpError(409, "That username is already taken.");
    }
    throw error;
  }

  res.status(201).json({ user });
});
