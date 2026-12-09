import { Router } from "express";
import { getUserForSession, requireAuth } from "./auth.js";

export const eventsRouter = Router();
// Response -> the account and session that opened the stream.
const clients = new Map();
// Overridable so tests do not have to wait out the real interval.
const HEARTBEAT_MS = Number(process.env.MARGIN_SSE_HEARTBEAT_MS) || 20_000;

eventsRouter.get("/workspace/events", requireAuth, (req, res) => {
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
  res.write("retry: 2000\n\n");

  const client = { user: req.user, token: req.sessionToken };
  clients.set(res, client);

  const heartbeat = setInterval(() => {
    // A stream is authorised once, when it opens. Re-check the session on every
    // beat so signing out, expiry, a password reset or disabling the account
    // cannot leave a live feed of workspace activity behind.
    let stillValid = false;
    try {
      stillValid = Boolean(getUserForSession(client.token));
    } catch {
      stillValid = false;
    }
    if (!stillValid) {
      endStream(res);
      return;
    }

    try {
      res.write(": ping\n\n");
    } catch {
      // The close handler removes this client.
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(res);
  };
  res.on("close", cleanup);
  req.on("close", cleanup);
  req.on("aborted", cleanup);
});

function endStream(res) {
  clients.delete(res);
  try {
    res.end();
  } catch {
    // Already closed.
  }
}

/**
 * Ends live feeds immediately, e.g. on logout or when an administrator revokes
 * access. Match by session `token`, by `userId`, or both; `exceptToken` spares
 * the caller's own session.
 */
export function closeEventStreams({ token = null, userId = null, exceptToken = null } = {}) {
  if (!token && !userId) return;
  for (const [res, client] of [...clients]) {
    if (token && client.token !== token) continue;
    if (userId && client.user?.id !== userId) continue;
    if (exceptToken && client.token === exceptToken) continue;
    endStream(res);
  }
}

/**
 * Tells connected workspace tabs to reload their permission-filtered tree.
 * When an audience set is supplied, only users who can see the affected
 * resources receive the event, so restricted IDs are not leaked.
 */
export function notifyWorkspaceChanged(payload = {}, audience = null) {
  if (clients.size === 0) return;
  const data = `event: change\ndata: ${JSON.stringify({
    ...payload,
    at: Date.now(),
  })}\n\n`;
  for (const [res, client] of clients) {
    if (audience && !audience.has(client.user.id)) continue;
    try {
      res.write(data);
    } catch {
      clients.delete(res);
    }
  }
}
