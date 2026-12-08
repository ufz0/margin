import { Router } from "express";
import { requireAuth } from "./auth.js";

export const eventsRouter = Router();
const clients = new Set();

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

  clients.add(res);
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

/** Tells every connected workspace tab to reload its permission-filtered tree. */
export function notifyWorkspaceChanged(payload = {}) {
  if (clients.size === 0) return;
  const data = `event: change\ndata: ${JSON.stringify({
    ...payload,
    at: Date.now(),
  })}\n\n`;
  for (const res of clients) {
    try {
      res.write(data);
    } catch {
      clients.delete(res);
    }
  }
}
