import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  pickUserColor,
  requireAdmin,
  requireAuth,
  validateNewPassword,
  validateUsername,
} from "./auth.js";
import { removeAvatarFiles } from "./avatars.js";
import { closeUserConnections } from "./collab.js";
import {
  getDb,
  getSelfSignupEnabled,
  hashSessionToken,
  setSelfSignupEnabled,
  toUser,
} from "./db.js";
import { HttpError } from "./errors.js";
import { closeEventStreams, notifyWorkspaceChanged } from "./events.js";
import { hashPassword } from "./passwords.js";

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

function listUsers(db) {
  return db
    .prepare(
      `SELECT id, username, color, is_admin, is_disabled, must_change_password, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all()
    .map(toUser);
}

function getUserRow(id) {
  return getDb()
    .prepare(
      "SELECT id, username, color, is_admin, is_disabled, must_change_password, created_at FROM users WHERE id = ?",
    )
    .get(id);
}

function revokeSessions(userId, exceptToken = null) {
  const db = getDb();
  if (exceptToken) {
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token <> ?").run(
      userId,
      hashSessionToken(exceptToken),
    );
  } else {
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }
  // Live workspace feeds were authorised by the sessions that were just removed.
  closeEventStreams({ userId, exceptToken });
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
    disabled: false,
    createdAt: Date.now(),
  };

  try {
    // The password an admin sets is a temporary one: the account has to
    // replace it at its first sign-in before it can use the workspace.
    db.prepare(
      `INSERT INTO users
         (id, username, username_lower, password_salt, password_hash, color, is_admin, must_change_password, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)`,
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

  res.status(201).json({ user: toUser(getUserRow(user.id)) });
});

adminRouter.patch("/users/:id", async (req, res) => {
  const db = getDb();
  const target = getUserRow(req.params.id);
  if (!target) throw new HttpError(404, "Account not found.");

  const isSelf = target.id === req.user.id;
  const body = req.body ?? {};
  const hasAdmin = Object.hasOwn(body, "isAdmin");
  const hasDisabled = Object.hasOwn(body, "disabled");
  const hasPassword = Object.hasOwn(body, "password");

  if (!hasAdmin && !hasDisabled && !hasPassword) {
    throw new HttpError(400, "Choose something to update.");
  }

  if (hasAdmin && typeof body.isAdmin !== "boolean") {
    throw new HttpError(400, "isAdmin must be true or false.");
  }
  if (hasDisabled && typeof body.disabled !== "boolean") {
    throw new HttpError(400, "disabled must be true or false.");
  }
  if (isSelf && hasAdmin && body.isAdmin === false) {
    throw new HttpError(400, "You can't remove your own administrator access.");
  }
  if (isSelf && hasDisabled && body.disabled === true) {
    throw new HttpError(400, "You can't disable your own account.");
  }

  const password = hasPassword ? validateNewPassword(body.password) : null;
  const credentials = password ? await hashPassword(password) : null;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (hasAdmin) {
      db.prepare("UPDATE users SET is_admin = ? WHERE id = ?").run(
        body.isAdmin ? 1 : 0,
        target.id,
      );
    }
    if (hasDisabled) {
      db.prepare("UPDATE users SET is_disabled = ? WHERE id = ?").run(
        body.disabled ? 1 : 0,
        target.id,
      );
    }
    if (credentials) {
      db.prepare(
        "UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?",
      ).run(credentials.salt, credentials.hash, target.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  if (hasDisabled && body.disabled) {
    revokeSessions(target.id);
    closeUserConnections(target.id, "Account disabled");
  }
  if (hasAdmin && !body.isAdmin) {
    closeUserConnections(target.id, "Administrator access removed", 4403);
  }
  if (credentials) {
    revokeSessions(target.id, isSelf ? req.sessionToken : null);
    if (!isSelf) closeUserConnections(target.id, "Password changed");
  }

  res.json({ user: toUser(getUserRow(target.id)) });
});

adminRouter.delete("/users/:id", async (req, res) => {
  const db = getDb();
  const target = getUserRow(req.params.id);
  if (!target) throw new HttpError(404, "Account not found.");
  if (target.id === req.user.id) {
    throw new HttpError(400, "You can't delete your own account.");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    // Keep shared content instead of blocking deletion on created_by references.
    db.prepare("UPDATE folders SET created_by = ? WHERE created_by = ?").run(
      req.user.id,
      target.id,
    );
    // A public link is a decision its owner made. Ownership moving to the
    // administrator must not carry that decision along, so transferred
    // documents go back to being private until their new owner shares them.
    db.prepare(
      "UPDATE documents SET created_by = ?, public_share = 0 WHERE created_by = ?",
    ).run(req.user.id, target.id);
    db.prepare("DELETE FROM users WHERE id = ?").run(target.id);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be rolled back by SQLite.
    }
    throw error;
  }

  closeUserConnections(target.id, "Account deleted");
  closeEventStreams({ userId: target.id });
  notifyWorkspaceChanged({ reason: "account-deleted", userId: target.id });
  await removeAvatarFiles(target.id);
  res.status(204).end();
});
