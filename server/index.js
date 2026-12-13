import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import { adminRouter } from "./admin.js";
import { attachUser, authRouter } from "./auth.js";
import { initAvatarIndex } from "./avatars.js";
import { attachCollab, closeCollab } from "./collab.js";
import { DATA_DIR, DIST_DIR, HOST, IS_PRODUCTION, PORT, TRUST_PROXY } from "./config.js";
import { closeDb, ensureSearchIndex, getDb } from "./db.js";
import { HttpError } from "./errors.js";
import { eventsRouter } from "./events.js";
import { workspaceRouter } from "./workspace.js";

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function requestOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin && req.headers["sec-fetch-site"] === "cross-site") return false;
  if (!origin) return true;

  try {
    const url = new URL(origin);
    const hosts = [req.headers.host, req.headers["x-forwarded-host"]].filter(Boolean);
    return hosts.includes(url.host);
  } catch {
    return false;
  }
}

const app = express();
app.disable("x-powered-by");
if (TRUST_PROXY) app.set("trust proxy", true);
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (IS_PRODUCTION) res.setHeader("Content-Security-Policy", CSP);
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// API responses can contain workspace data; never let a proxy or browser cache them.
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// Reject cross-origin state changes even if a deployment relaxes SameSite.
app.use("/api", (req, res, next) => {
  if (SAFE_METHODS.has(req.method) || requestOriginAllowed(req)) {
    next();
    return;
  }
  res.status(403).json({ error: "Cross-origin request blocked." });
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api", attachUser);

// An account that an administrator created and that still runs on its
// temporary password may only reach the endpoints that let it set a new one.
// Everything else is refused until the password belongs to the account owner.
const TEMPORARY_PASSWORD_ALLOWED_PATHS = new Set([
  "/auth/config",
  "/auth/me",
  "/auth/logout",
  "/auth/password",
]);
app.use("/api", (req, res, next) => {
  if (!req.user?.mustChangePassword) return next();
  if (TEMPORARY_PASSWORD_ALLOWED_PATHS.has(req.path)) return next();
  res.status(403).json({
    error: "You must change your temporary password before you can use Margin.",
  });
});

app.use("/api/auth", authRouter);
app.use("/api/admin", adminRouter);
app.use("/api", eventsRouter);
app.use("/api", workspaceRouter);

// Unknown API routes stay JSON, including when the caller is not signed in.
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Serve the built client whenever it is present. This also keeps a plain
// `docker run` working even if NODE_ENV was not set to production.
const indexHtml = path.join(DIST_DIR, "index.html");
const hasWebClient = fs.existsSync(indexHtml);
if (hasWebClient) {
  app.use(express.static(DIST_DIR, { index: false }));

  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (req.path === "/api" || req.path.startsWith("/api/")) return next();
    if (req.path === "/collab" || req.path.startsWith("/collab/")) return next();
    if (path.extname(req.path)) return next();
    res.sendFile(indexHtml, (error) => {
      if (error) next(error);
    });
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) {
    res.end();
    return;
  }

  let status = 500;
  let message = "Something went wrong.";

  if (error instanceof HttpError) {
    status = error.status;
    message = error.message;
  } else if (error.type === "entity.parse.failed") {
    status = 400;
    message = "Invalid JSON body.";
  } else if (error.type === "entity.too.large") {
    status = 413;
    message = "Request body is too large.";
  } else if (error.type === "entity.unsupported") {
    status = 415;
    message = "Unsupported request body.";
  } else if (error.status >= 400 && error.status < 500) {
    status = error.status;
    message = error.status === 404 ? "Not found" : "Bad request.";
  }

  if (status >= 500) {
    console.error("[api]", error);
  }

  res.status(status).json({ error: message });
});

const server = http.createServer(app);
attachCollab(server);

async function start() {
  getDb();
  initAvatarIndex();
  await ensureSearchIndex();

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(PORT, HOST);
  });

  console.log(`Margin listening on http://${HOST}:${PORT}`);
  console.log(
    hasWebClient
      ? `Serving web client from ${DIST_DIR}`
      : "No built web client found (run npm run build or use the Docker image)",
  );
  console.log(`Data directory: ${DATA_DIR}`);
}

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  const forceExit = setTimeout(() => {
    console.error("[server] Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  console.log(`\n[server] ${signal} received, shutting down...`);

  try {
    await closeCollab();
  } catch (error) {
    console.error(`[server] Error closing collaboration server: ${error.message}`);
  }

  try {
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        finish();
      }, 2_000);
      timer.unref?.();

      server.close(finish);
      server.closeIdleConnections?.();
    });
  } catch (error) {
    console.error(`[server] Error closing HTTP server: ${error.message}`);
  }

  closeDb();
  clearTimeout(forceExit);
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

try {
  await start();
} catch (error) {
  console.error(`[server] Could not start: ${error.stack || error.message}`);
  closeDb();
  process.exit(1);
}
