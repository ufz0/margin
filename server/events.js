import { Router } from "express";
import { requireAuth } from "./auth.js";

export const eventsRouter = Router();
const clients = new Map();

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

  clients.set(res, req.user);
  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      // The close handler removes this client.
    }
  }, 20_000);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(res);
  };
  req.on("close", cleanup);
  req.on("aborted", cleanup);
});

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
  for (const [res, user] of clients) {
    if (audience && !audience.has(user.id)) continue;
    try {
      res.write(data);
    } catch {
      clients.delete(res);
    }
  }
}
