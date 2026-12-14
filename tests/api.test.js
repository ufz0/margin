import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebSocket } from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

const ROOT_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PASSWORD = "margin-pass-123";
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z2S8AAAAASUVORK5CYII=",
  "base64",
);

let child = null;
let dataDir = null;
let baseUrl = null;
let wsBaseUrl = null;
let logs = "";
let usernameCounter = 0;
let adminSession = null;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitFor(check, { timeout = 5000, interval = 50, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function uniqueUsername(prefix = "tester") {
  const suffix = `${Date.now().toString(36)}${(usernameCounter++).toString(36)}`;
  return `${prefix}${suffix}`.toLowerCase().slice(0, 32);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForHealth() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Server exited before becoming healthy.\n${logs}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) return;
    } catch {
      // Server has not bound yet.
    }
    await delay(100);
  }
  throw new Error(`Server did not become healthy within 15s.\n${logs}`);
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  store(headers) {
    const values =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : headers.get("set-cookie")
          ? [headers.get("set-cookie")]
          : [];

    for (const header of values) {
      const [pair] = header.split(";");
      const separator = pair.indexOf("=");
      if (separator === -1) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const expired =
        value.length === 0 ||
        /max-age=0(?:[;\s]|$)/i.test(header) ||
        /expires=thu, 01 jan 1970/i.test(header);
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get(name) {
    return this.cookies.get(name);
  }

  set(name, value) {
    this.cookies.set(name, value);
  }

  header() {
    return [...this.cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }
}

function createClient() {
  const jar = new CookieJar();

  return {
    jar,
    async request(pathname, { method = "GET", body, rawBody, headers = {} } = {}) {
      const requestHeaders = { ...headers };
      const cookie = jar.header();
      const hasCookie = Object.keys(requestHeaders).some(
        (name) => name.toLowerCase() === "cookie",
      );
      if (cookie && !hasCookie) requestHeaders.Cookie = cookie;

      let payload;
      if (rawBody !== undefined) {
        if (!requestHeaders["Content-Type"]) {
          requestHeaders["Content-Type"] = "application/octet-stream";
        }
        payload = rawBody;
      } else if (body !== undefined) {
        requestHeaders["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }

      const response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: requestHeaders,
        body: payload,
        redirect: "manual",
      });
      jar.store(response.headers);

      const text = await response.text();
      let parsed = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      return { status: response.status, body: parsed, headers: response.headers };
    },
  };
}

/**
 * Sends a request with an explicit Host header, which fetch cannot do. Needed to
 * see how the app behaves behind a proxy that forwards a different host.
 */
function proxiedRequest(pathname, { body, host, forwardedHost, origin, cookie }) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: new URL(baseUrl).port,
        path: pathname,
        method: "POST",
        // Without this, node fills Host from the connection instead of the
        // header the proxy would have forwarded.
        setHost: false,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Host: host,
          Origin: origin,
          ...(forwardedHost ? { "X-Forwarded-Host": forwardedHost } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, body: text }));
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

function assertUserShape(user) {
  assert.ok(user && typeof user === "object");
  assert.deepEqual(Object.keys(user).sort(), [
    "color",
    "createdAt",
    "disabled",
    "hasAvatar",
    "id",
    "isAdmin",
    "mustChangePassword",
    "username",
  ]);
  assert.match(user.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(typeof user.username, "string");
  assert.match(user.color, /^#[0-9a-f]{6}$/i);
  assert.equal(typeof user.isAdmin, "boolean");
  assert.equal(typeof user.disabled, "boolean");
  assert.equal(typeof user.mustChangePassword, "boolean");
  assert.equal(typeof user.hasAvatar, "boolean");
  assert.equal(typeof user.createdAt, "number");
}

async function registerUser(client = createClient(), prefix = "tester") {
  const username = uniqueUsername(prefix);
  const response = await client.request("/api/auth/register", {
    method: "POST",
    body: { username, password: PASSWORD },
  });
  assert.equal(response.status, 201, `register failed: ${JSON.stringify(response.body)}`);
  assertUserShape(response.body.user);
  return { client, username, password: PASSWORD, user: response.body.user };
}

function documentStatePath(documentId) {
  return path.join(dataDir, "docs", `${documentId}.bin`);
}

async function readSavedContent(filePath) {
  const state = await fs.readFile(filePath);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(state));
    return doc.getText("content").toString();
  } finally {
    doc.destroy();
  }
}

function waitForSocketClose(ws, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
      reject(new Error("Timed out waiting for WebSocket close"));
    }, timeout);

    ws.once("error", () => {
      // A close event normally follows; the timer covers the rest.
    });
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

/** Resolves with the HTTP status when the upgrade is rejected, else "open". */
function tryUpgrade(documentId, cookie, origin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/collab/${documentId}`, {
      headers: { Cookie: cookie, Origin: origin },
    });
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
      reject(new Error("Timed out opening WebSocket"));
    }, 5000);

    ws.on("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      const status = response.statusCode;
      response.resume();
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
      resolve(status);
    });
    ws.on("open", () => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      resolve("open");
    });
    ws.on("error", () => {
      // A rejected upgrade is reported through unexpected-response.
    });
  });
}

class CollabClient {
  constructor(documentId, cookie) {
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
    this.closing = false;
    this.closePromise = null;

    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
    this.synced = new Promise((resolve, reject) => {
      this.resolveSynced = resolve;
      this.rejectSynced = reject;
    });

    this.ws = new WebSocket(`${wsBaseUrl}/collab/${documentId}`, {
      headers: { Cookie: cookie },
    });

    this.opened = new Promise((resolve, reject) => {
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
    });

    this.ws.on("message", (data) => this.handleMessage(data));
    this.ws.on("error", (error) => {
      this.rejectSynced?.(error);
    });
    this.ws.on("close", (code, reason) => {
      this.resolveClosed({ code, reason: reason.toString() });
    });

    this.doc.on("update", (update, origin) => {
      if (origin === "server" || this.closing) return;
      this.sendSyncUpdate(update);
    });

    this.awareness.on("update", ({ added, updated, removed }, origin) => {
      if (origin === "server" || this.closing) return;
      const clientIds = [...added, ...updated, ...removed];
      if (clientIds.length === 0) return;

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, clientIds),
      );
      this.send(encoding.toUint8Array(encoder));
    });
  }

  async connect() {
    await withTimeout(this.opened, 5000, "WebSocket open");
    this.sendSyncStep1();
    await withTimeout(this.synced, 8000, "initial Yjs sync");
    return this;
  }

  get content() {
    return this.doc.getText("content").toString();
  }

  send(payload) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(payload);
  }

  sendSyncStep1() {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    this.send(encoding.toUint8Array(encoder));
  }

  sendSyncUpdate(update) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.send(encoding.toUint8Array(encoder));
  }

  handleMessage(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const decoder = decoding.createDecoder(bytes);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      const syncType = syncProtocol.readSyncMessage(decoder, encoder, this.doc, "server");
      if (encoding.length(encoder) > 1) this.send(encoding.toUint8Array(encoder));

      if (syncType === syncProtocol.messageYjsSyncStep2 && this.resolveSynced) {
        this.resolveSynced();
        this.resolveSynced = null;
      }
    } else if (messageType === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(
        this.awareness,
        decoding.readVarUint8Array(decoder),
        "server",
      );
    }
  }

  async close() {
    if (this.closePromise) return this.closePromise;

    this.closePromise = (async () => {
      this.closing = true;
      if (
        this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING
      ) {
        try {
          this.ws.close(1000, "test complete");
        } catch {
          // Already closing.
        }
      }
      await withTimeout(this.closed, 5000, "WebSocket close").catch(() => {});
      this.awareness.destroy();
      this.doc.destroy();
    })();

    return this.closePromise;
  }
}

before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "margin-api-"));
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;

  child = spawn(process.execPath, ["server/index.js"], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(port),
      DATA_DIR: dataDir,
      COOKIE_SECURE: "false",
      TRUST_PROXY: "true",
      // Shorten the collaboration session sweep so tests can exercise it
      // instead of waiting out the production 30-second interval.
      SESSION_SWEEP_MS: "2000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    logs += chunk;
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk;
  });

  await waitForHealth();
});

after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, delay(6000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await Promise.race([exited, delay(2000)]);
    }
  }

  if (dataDir) {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("health endpoint responds without a session", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("first account becomes an admin who controls signup and user creation", async () => {
  const adminClient = createClient();
  const initialConfig = await adminClient.request("/api/auth/config");
  assert.equal(initialConfig.status, 200);
  assert.deepEqual(initialConfig.body, { selfSignupEnabled: true, hasUsers: false });

  const ownerName = uniqueUsername("owner");
  const ownerResponse = await adminClient.request("/api/auth/register", {
    method: "POST",
    body: { username: ownerName, password: PASSWORD },
  });
  assert.equal(ownerResponse.status, 201);
  assert.equal(ownerResponse.body.user.isAdmin, true);
  assertUserShape(ownerResponse.body.user);
  adminSession = {
    client: adminClient,
    user: ownerResponse.body.user,
    username: ownerName,
    password: PASSWORD,
  };

  const afterOwner = await adminClient.request("/api/auth/config");
  assert.equal(afterOwner.body.hasUsers, true);
  assert.equal(afterOwner.body.selfSignupEnabled, true);

  const memberClient = createClient();
  const memberName = uniqueUsername("member");
  const memberResponse = await memberClient.request("/api/auth/register", {
    method: "POST",
    body: { username: memberName, password: PASSWORD },
  });
  assert.equal(memberResponse.status, 201);
  assert.equal(memberResponse.body.user.isAdmin, false);

  // Members cannot administer the workspace.
  assert.equal((await memberClient.request("/api/admin/settings")).status, 403);
  assert.equal(
    (
      await memberClient.request("/api/admin/users", {
        method: "POST",
        body: { username: uniqueUsername("forbidden"), password: PASSWORD },
      })
    ).status,
    403,
  );

  assert.equal((await adminClient.request("/api/admin/settings")).status, 200);
  const adminUsers = await adminClient.request("/api/admin/users");
  assert.equal(adminUsers.status, 200);
  assert.ok(adminUsers.body.users.some((user) => user.id === ownerResponse.body.user.id));

  const disabled = await adminClient.request("/api/admin/settings", {
    method: "PATCH",
    body: { selfSignupEnabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.selfSignupEnabled, false);
  assert.equal(
    (await adminClient.request("/api/auth/config")).body.selfSignupEnabled,
    false,
  );

  const blocked = await createClient().request("/api/auth/register", {
    method: "POST",
    body: { username: uniqueUsername("blocked"), password: PASSWORD },
  });
  assert.equal(blocked.status, 403);
  assert.match(blocked.body.error, /self sign-up is disabled/i);

  // Admins can still create accounts while public signup is off.
  const createdName = uniqueUsername("created");
  const created = await adminClient.request("/api/admin/users", {
    method: "POST",
    body: { username: createdName, password: PASSWORD },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.user.username, createdName);
  assert.equal(created.body.user.isAdmin, false);
  assertUserShape(created.body.user);

  const createdLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: createdName, password: PASSWORD },
  });
  assert.equal(createdLogin.status, 200);
  assert.equal(createdLogin.body.user.isAdmin, false);

  const enabled = await adminClient.request("/api/admin/settings", {
    method: "PATCH",
    body: { selfSignupEnabled: true },
  });
  assert.equal(enabled.body.selfSignupEnabled, true);

  const openAgain = await createClient().request("/api/auth/register", {
    method: "POST",
    body: { username: uniqueUsername("open"), password: PASSWORD },
  });
  assert.equal(openAgain.status, 201);
  assert.equal(openAgain.body.user.isAdmin, false);
});

test("admins can promote, disable, change passwords, and delete accounts", async () => {
  assert.ok(adminSession, "the bootstrap admin should have been created");
  const { client: adminClient, user: adminUser } = adminSession;

  const targetName = uniqueUsername("managed");
  const created = await adminClient.request("/api/admin/users", {
    method: "POST",
    body: { username: targetName, password: PASSWORD },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const target = created.body.user;
  assert.equal(target.disabled, false);
  assertUserShape(target);

  const targetClient = createClient();
  const targetLogin = await targetClient.request("/api/auth/login", {
    method: "POST",
    body: { username: targetName, password: PASSWORD },
  });
  assert.equal(targetLogin.status, 200);
  assert.equal(targetLogin.body.user.mustChangePassword, true);

  // The admin-created account starts on a temporary password; it sets its own
  // before the workspace opens for it.
  const targetSetup = await targetClient.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "target-own-pass-1" },
  });
  assert.equal(targetSetup.status, 200);
  assert.equal(targetSetup.body.user.mustChangePassword, false);

  const promoted = await adminClient.request(`/api/admin/users/${target.id}`, {
    method: "PATCH",
    body: { isAdmin: true },
  });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.user.isAdmin, true);
  assert.equal((await targetClient.request("/api/admin/settings")).status, 200);

  const demoted = await adminClient.request(`/api/admin/users/${target.id}`, {
    method: "PATCH",
    body: { isAdmin: false },
  });
  assert.equal(demoted.status, 200);
  assert.equal(demoted.body.user.isAdmin, false);
  assert.equal((await targetClient.request("/api/admin/settings")).status, 403);

  const selfDemote = await adminClient.request(`/api/admin/users/${adminUser.id}`, {
    method: "PATCH",
    body: { isAdmin: false },
  });
  assert.equal(selfDemote.status, 400);
  const selfDisable = await adminClient.request(`/api/admin/users/${adminUser.id}`, {
    method: "PATCH",
    body: { disabled: true },
  });
  assert.equal(selfDisable.status, 400);
  const selfDelete = await adminClient.request(`/api/admin/users/${adminUser.id}`, {
    method: "DELETE",
  });
  assert.equal(selfDelete.status, 400);

  const newPassword = "changed-pass-456";
  const passwordUpdate = await adminClient.request(`/api/admin/users/${target.id}`, {
    method: "PATCH",
    body: { password: newPassword },
  });
  assert.equal(passwordUpdate.status, 200);
  assert.equal((await targetClient.request("/api/auth/me")).status, 401);
  assert.equal(
    (
      await createClient().request("/api/auth/login", {
        method: "POST",
        body: { username: targetName, password: PASSWORD },
      })
    ).status,
    401,
  );

  const passwordClient = createClient();
  const newLogin = await passwordClient.request("/api/auth/login", {
    method: "POST",
    body: { username: targetName, password: newPassword },
  });
  assert.equal(newLogin.status, 200);

  const targetDocument = await passwordClient.request("/api/documents", {
    method: "POST",
    body: { title: "Transferred document" },
  });
  assert.equal(targetDocument.status, 201);
  const transferredId = targetDocument.body.document.id;

  const disabled = await adminClient.request(`/api/admin/users/${target.id}`, {
    method: "PATCH",
    body: { disabled: true },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.user.disabled, true);
  assert.equal((await passwordClient.request("/api/auth/me")).status, 401);
  const disabledLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: targetName, password: newPassword },
  });
  assert.equal(disabledLogin.status, 403);
  assert.match(disabledLogin.body.error, /disabled/i);

  const listed = await adminClient.request("/api/admin/users");
  assert.equal(listed.body.users.find((user) => user.id === target.id).disabled, true);

  const enabled = await adminClient.request(`/api/admin/users/${target.id}`, {
    method: "PATCH",
    body: { disabled: false },
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.user.disabled, false);
  assert.equal(
    (
      await createClient().request("/api/auth/login", {
        method: "POST",
        body: { username: targetName, password: newPassword },
      })
    ).status,
    200,
  );

  assert.equal(
    (await adminClient.request(`/api/admin/users/${target.id}`, { method: "DELETE" })).status,
    204,
  );
  assert.equal(
    (
      await createClient().request("/api/auth/login", {
        method: "POST",
        body: { username: targetName, password: newPassword },
      })
    ).status,
    401,
  );
  assert.equal(
    (await adminClient.request("/api/admin/users")).body.users.some(
      (user) => user.id === target.id,
    ),
    false,
  );

  const transferred = await adminClient.request(`/api/documents/${transferredId}`);
  assert.equal(transferred.status, 200);
  assert.equal(transferred.body.document.title, "Transferred document");
  assert.equal(transferred.body.document.createdBy, adminUser.id);
});

test("members change their own password and username from their session", async () => {
  const member = await registerUser();

  // A second session proves that a password change revokes the other sessions.
  const secondSession = createClient();
  const secondLogin = await secondSession.request("/api/auth/login", {
    method: "POST",
    body: { username: member.username, password: PASSWORD },
  });
  assert.equal(secondLogin.status, 200);

  const me = await member.client.request("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.isOwner, false);
  assert.equal(me.body.user.id, member.user.id);

  // The current password is required, must be correct, and the new password
  // must be valid and different.
  const missing = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { newPassword: "brand-new-pass-1" },
  });
  assert.equal(missing.status, 400);
  const wrong = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: "not-the-password", newPassword: "brand-new-pass-1" },
  });
  assert.equal(wrong.status, 403);
  const unchanged = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: PASSWORD },
  });
  assert.equal(unchanged.status, 400);
  const tooShort = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "short" },
  });
  assert.equal(tooShort.status, 400);

  const changed = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "brand-new-pass-1" },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assertUserShape(changed.body.user);

  // The current session survives; the old password stops working.
  assert.equal((await member.client.request("/api/auth/me")).status, 200);
  assert.equal(
    (
      await createClient().request("/api/auth/login", {
        method: "POST",
        body: { username: member.username, password: PASSWORD },
      })
    ).status,
    401,
  );
  const newLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: member.username, password: "brand-new-pass-1" },
  });
  assert.equal(newLogin.status, 200);
  assert.equal(newLogin.body.isOwner, false);
  // The other session was signed out with the old password.
  assert.equal((await secondSession.request("/api/auth/me")).status, 401);

  // Username changes apply to the account and to future sign-ins.
  const newName = uniqueUsername("renamed");
  const renamed = await member.client.request("/api/auth/username", {
    method: "PATCH",
    body: { username: newName },
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assertUserShape(renamed.body.user);
  assert.equal(renamed.body.user.username, newName);
  assert.equal((await member.client.request("/api/auth/me")).body.user.username, newName);
  const renamedLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: newName, password: "brand-new-pass-1" },
  });
  assert.equal(renamedLogin.status, 200);

  // Usernames stay unique case-insensitively and must pass validation.
  const taken = await registerUser();
  const duplicate = await member.client.request("/api/auth/username", {
    method: "PATCH",
    body: { username: taken.username.toUpperCase() },
  });
  assert.equal(duplicate.status, 409);
  const invalid = await member.client.request("/api/auth/username", {
    method: "PATCH",
    body: { username: "x" },
  });
  assert.equal(invalid.status, 400);
});

test("repeated wrong passwords on self-service routes are rate limited", async () => {
  const member = await registerUser();

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await member.client.request("/api/auth/password", {
      method: "POST",
      body: { currentPassword: `wrong-pass-${attempt}`, newPassword: "brand-new-pass-1" },
    });
    assert.equal(response.status, 403);
  }

  // Even the correct password is refused once the limit is reached.
  const blocked = await member.client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "brand-new-pass-1" },
  });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /too many/i);

  // The account itself is untouched and can still sign in with its password.
  const login = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: member.username, password: PASSWORD },
  });
  assert.equal(login.status, 200);
});

test("a member can delete their own account and their content moves to the owner", async () => {
  assert.ok(adminSession, "the bootstrap admin should have been created");
  const member = await registerUser();

  const document = await member.client.request("/api/documents", {
    method: "POST",
    body: { title: "Member's notes" },
  });
  assert.equal(document.status, 201);
  const documentId = document.body.document.id;

  // Deletion needs the account password and keeps the session until it succeeds.
  const missing = await member.client.request("/api/auth/account", {
    method: "DELETE",
    body: {},
  });
  assert.equal(missing.status, 400);
  const wrong = await member.client.request("/api/auth/account", {
    method: "DELETE",
    body: { password: "not-the-password" },
  });
  assert.equal(wrong.status, 403);
  assert.equal((await member.client.request("/api/auth/me")).status, 200);

  const deleted = await member.client.request("/api/auth/account", {
    method: "DELETE",
    body: { password: PASSWORD },
  });
  assert.equal(deleted.status, 204);

  // The account and all of its sessions are gone.
  assert.equal(
    (
      await createClient().request("/api/auth/login", {
        method: "POST",
        body: { username: member.username, password: PASSWORD },
      })
    ).status,
    401,
  );
  assert.equal((await member.client.request("/api/auth/me")).status, 401);

  // The content stayed in the workspace, now owned by the workspace owner.
  const transferred = await adminSession.client.request(`/api/documents/${documentId}`);
  assert.equal(transferred.status, 200);
  assert.equal(transferred.body.document.title, "Member's notes");
  assert.equal(transferred.body.document.createdBy, adminSession.user.id);
});

test("the workspace owner cannot delete their own account", async () => {
  assert.ok(adminSession, "the bootstrap admin should have been created");
  const response = await adminSession.client.request("/api/auth/account", {
    method: "DELETE",
    body: { password: PASSWORD },
  });
  assert.equal(response.status, 403);
  assert.match(response.body.error, /owner/i);
  assert.equal((await adminSession.client.request("/api/auth/me")).status, 200);
});

test("users can set, replace and remove their profile picture", async () => {
  const member = await registerUser();
  assert.equal(member.user.hasAvatar, false);
  assert.equal(
    (await member.client.request(`/api/users/${member.user.id}/avatar`)).status,
    404,
  );

  const uploaded = await member.client.request("/api/auth/avatar", {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.equal(uploaded.body.user.hasAvatar, true);
  assertUserShape(uploaded.body.user);

  const fetched = await fetch(`${baseUrl}/api/users/${member.user.id}/avatar`, {
    headers: { Cookie: member.client.jar.header() },
  });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), TINY_PNG);

  // Another member sees the picture; anonymous callers do not.
  const other = await registerUser();
  assert.equal(
    (await other.client.request(`/api/users/${member.user.id}/avatar`)).status,
    200,
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/users/${member.user.id}/avatar`)).status,
    401,
  );

  // A new picture replaces the old file instead of stacking up.
  const gif = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.alloc(64)]);
  const replaced = await member.client.request("/api/auth/avatar", {
    method: "POST",
    rawBody: gif,
    headers: { "Content-Type": "image/gif" },
  });
  assert.equal(replaced.status, 200);
  const fetchedGif = await fetch(`${baseUrl}/api/users/${member.user.id}/avatar`, {
    headers: { Cookie: member.client.jar.header() },
  });
  assert.equal(fetchedGif.headers.get("content-type"), "image/gif");
  assert.deepEqual(await fs.readdir(path.join(dataDir, "avatars")), [
    `${member.user.id}.gif`,
  ]);

  // Removing falls back to the generated avatar.
  const removed = await member.client.request("/api/auth/avatar", { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.user.hasAvatar, false);
  assert.equal(
    (await member.client.request(`/api/users/${member.user.id}/avatar`)).status,
    404,
  );
  assert.deepEqual(await fs.readdir(path.join(dataDir, "avatars")), []);

  // Garbage and oversized uploads are rejected.
  const garbage = await member.client.request("/api/auth/avatar", {
    method: "POST",
    rawBody: Buffer.from("not an image at all"),
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(garbage.status, 415);
  const oversized = await member.client.request("/api/auth/avatar", {
    method: "POST",
    rawBody: Buffer.alloc(5 * 1024 * 1024 + 64),
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(oversized.status, 413);

  // Deleting an account removes its picture from disk.
  const doomed = await registerUser();
  await doomed.client.request("/api/auth/avatar", {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(
    (
      await adminSession.client.request(`/api/admin/users/${doomed.user.id}`, {
        method: "DELETE",
      })
    ).status,
    204,
  );
  const files = await fs.readdir(path.join(dataDir, "avatars"));
  assert.equal(files.includes(`${doomed.user.id}.png`), false);
});

test("an account created by an admin must change its temporary password before first use", async () => {
  assert.ok(adminSession, "the bootstrap admin should have been created");
  const invitedName = uniqueUsername("invited");
  const created = await adminSession.client.request("/api/admin/users", {
    method: "POST",
    body: { username: invitedName, password: PASSWORD },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.mustChangePassword, true);
  assertUserShape(created.body.user);

  // Self-registered accounts set their own password from the start.
  const selfRegistered = await registerUser();
  assert.equal(selfRegistered.user.mustChangePassword, false);

  const client = createClient();
  const login = await client.request("/api/auth/login", {
    method: "POST",
    body: { username: invitedName, password: PASSWORD },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.mustChangePassword, true);
  assert.equal(login.body.isOwner, false);

  // Only the session and the password change are reachable.
  const me = await client.request("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.user.mustChangePassword, true);
  const tree = await client.request("/api/tree");
  assert.equal(tree.status, 403);
  assert.match(tree.body.error, /temporary password/i);
  assert.equal(
    (
      await client.request("/api/documents", {
        method: "POST",
        body: { title: "Too early" },
      })
    ).status,
    403,
  );
  assert.equal((await client.request("/api/admin/settings")).status, 403);
  assert.equal((await client.request("/api/users")).status, 403);

  // Collaboration sockets are closed for an account still on its temporary
  // password, before any document is opened.
  const socket = new WebSocket(`${wsBaseUrl}/collab/${randomUUID()}`, {
    headers: { Cookie: client.jar.header() },
  });
  const closeCode = await withTimeout(
    new Promise((resolve) => socket.once("close", (code) => resolve(code))),
    5000,
    "collab socket to close for a pending password",
  );
  assert.equal(closeCode, 4403);

  // Changing the temporary password lifts the restriction.
  const changed = await client.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "own-pass-321" },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.user.mustChangePassword, false);

  assert.equal((await client.request("/api/tree")).status, 200);
  const document = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Finally" },
  });
  assert.equal(document.status, 201);

  // The new password signs in without the restriction.
  const fresh = createClient();
  const freshLogin = await fresh.request("/api/auth/login", {
    method: "POST",
    body: { username: invitedName, password: "own-pass-321" },
  });
  assert.equal(freshLogin.status, 200);
  assert.equal(freshLogin.body.user.mustChangePassword, false);
});

test("register creates a user and a session cookie", async () => {
  const client = createClient();
  const username = uniqueUsername("alice");
  const response = await client.request("/api/auth/register", {
    method: "POST",
    body: { username, password: PASSWORD },
  });

  assert.equal(response.status, 201);
  assertUserShape(response.body.user);
  assert.equal(response.body.user.username, username);

  const setCookies = response.headers.getSetCookie();
  const sessionHeader = setCookies.find((value) => value.startsWith("margin_session="));
  assert.ok(sessionHeader, "expected a margin_session cookie");
  assert.match(sessionHeader, /HttpOnly/i);
  assert.match(sessionHeader, /SameSite=Lax/i);
  assert.doesNotMatch(sessionHeader, /;\s*Secure/i);

  const token = client.jar.get("margin_session");
  assert.equal(typeof token, "string");
  assert.equal(token.length, 43);

  const me = await client.request("/api/auth/me");
  assert.equal(me.status, 200);
  assert.deepEqual(me.body.user, response.body.user);

  const users = await client.request("/api/users");
  assert.equal(users.status, 200);
  assert.ok(users.body.users.some((user) => user.id === response.body.user.id));
  for (const listed of users.body.users) assertUserShape(listed);
});

test("duplicate usernames are rejected case-insensitively", async () => {
  const first = await registerUser(createClient(), "dupe");
  const secondClient = createClient();
  const duplicate = await secondClient.request("/api/auth/register", {
    method: "POST",
    body: { username: first.username.toUpperCase(), password: PASSWORD },
  });

  assert.equal(duplicate.status, 409);
  assert.equal(typeof duplicate.body.error, "string");
  assert.match(duplicate.body.error, /taken/i);
  assert.equal(secondClient.jar.get("margin_session"), undefined);
});

test("register validates usernames and password length", async () => {
  const client = createClient();
  const shortPassword = await client.request("/api/auth/register", {
    method: "POST",
    body: { username: uniqueUsername("short"), password: "1234567" },
  });
  assert.equal(shortPassword.status, 400);
  assert.match(shortPassword.body.error, /8/);

  const longPassword = await client.request("/api/auth/register", {
    method: "POST",
    body: { username: uniqueUsername("long"), password: "x".repeat(129) },
  });
  assert.equal(longPassword.status, 400);

  const shortUsername = await client.request("/api/auth/register", {
    method: "POST",
    body: { username: "a", password: PASSWORD },
  });
  assert.equal(shortUsername.status, 400);

  const badUsername = await client.request("/api/auth/register", {
    method: "POST",
    body: { username: "not allowed", password: PASSWORD },
  });
  assert.equal(badUsername.status, 400);

  const missingBody = await client.request("/api/auth/register", { method: "POST" });
  assert.equal(missingBody.status, 400);
  assert.equal(typeof missingBody.body.error, "string");
});

test("login rejects a wrong password and accepts the right one", async () => {
  const registered = await registerUser(createClient(), "login");
  const client = createClient();

  const wrong = await client.request("/api/auth/login", {
    method: "POST",
    body: { username: registered.username, password: "wrong-password" },
  });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body.error, /incorrect/i);

  const unknown = await client.request("/api/auth/login", {
    method: "POST",
    body: { username: uniqueUsername("nobody"), password: PASSWORD },
  });
  assert.equal(unknown.status, 401);

  const correct = await client.request("/api/auth/login", {
    method: "POST",
    body: { username: registered.username.toUpperCase(), password: PASSWORD },
  });
  assert.equal(correct.status, 200);
  assert.equal(correct.body.user.id, registered.user.id);
  assert.ok(client.jar.get("margin_session"));

  const me = await client.request("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, registered.user.id);
});

test("me rejects requests without a session", async () => {
  const client = createClient();
  const me = await client.request("/api/auth/me");
  assert.equal(me.status, 401);
  assert.deepEqual(me.body, { error: "Not signed in" });
});

test("documents can be created, listed, renamed, moved, and deleted without touching content", async () => {
  const { client, user } = await registerUser(createClient(), "docs");

  const folderResponse = await client.request("/api/folders", {
    method: "POST",
    body: { name: "  Projects  ", parentId: null },
  });
  assert.equal(folderResponse.status, 201);
  const folder = folderResponse.body.folder;
  assert.equal(folder.name, "Projects");
  assert.equal(folder.parentId, null);
  assert.equal(folder.createdBy, user.id);

  const createResponse = await client.request("/api/documents", {
    method: "POST",
    body: { title: "  Draft notes  ", folderId: null },
  });
  assert.equal(createResponse.status, 201);
  const document = createResponse.body.document;
  assert.equal(document.title, "Draft notes");
  assert.equal(document.folderId, null);
  assert.equal(document.createdBy, user.id);
  assert.equal(typeof document.createdAt, "number");
  assert.equal(typeof document.updatedAt, "number");

  const stateFile = documentStatePath(document.id);
  const initialState = await fs.readFile(stateFile);
  assert.equal(
    await readSavedContent(stateFile),
    "# Draft notes\n\n",
    "a titled document should start with a markdown heading",
  );

  const tree = await client.request("/api/tree");
  assert.equal(tree.status, 200);
  assert.ok(tree.body.folders.some((item) => item.id === folder.id));
  assert.ok(tree.body.documents.some((item) => item.id === document.id));

  const renamed = await client.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { title: "Final notes" },
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.document.title, "Final notes");
  assert.equal(renamed.body.document.folderId, null);
  assert.ok(renamed.body.document.updatedAt >= document.updatedAt);

  const afterRenameState = await fs.readFile(stateFile);
  assert.deepEqual(
    afterRenameState,
    initialState,
    "renaming must not rewrite Yjs content",
  );

  const badMove = await client.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { folderId: randomUUID() },
  });
  assert.equal(badMove.status, 400);

  const moved = await client.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { folderId: folder.id },
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.document.folderId, folder.id);

  const fetched = await client.request(`/api/documents/${document.id}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.document.title, "Final notes");
  assert.equal(fetched.body.document.folderId, folder.id);

  const untitledResponse = await client.request("/api/documents", {
    method: "POST",
    body: { folderId: folder.id },
  });
  assert.equal(untitledResponse.status, 201);
  const untitled = untitledResponse.body.document;
  assert.equal(untitled.title, "Untitled document");
  assert.equal(untitled.folderId, folder.id);

  const untitledFile = documentStatePath(untitled.id);
  assert.equal(await readSavedContent(untitledFile), "", "untitled documents start empty");

  const deleted = await client.request(`/api/documents/${untitled.id}`, {
    method: "DELETE",
  });
  assert.equal(deleted.status, 204);
  await assert.rejects(fs.access(untitledFile));
  assert.equal((await client.request(`/api/documents/${untitled.id}`)).status, 404);
});

test("imports Markdown content verbatim when creating a document", async () => {
  const { client } = await registerUser(createClient(), "import");

  const folderResponse = await client.request("/api/folders", {
    method: "POST",
    body: { name: "Imports", parentId: null },
  });
  assert.equal(folderResponse.status, 201);
  const folder = folderResponse.body.folder;

  const markdown = "---\ntitle: Imported\n---\n\n# Imported notes\n\n- one\n- two\n";
  const importedResponse = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Imported notes", content: markdown, folderId: folder.id },
  });
  assert.equal(importedResponse.status, 201);
  const imported = importedResponse.body.document;
  assert.equal(imported.title, "Imported notes");
  assert.equal(imported.folderId, folder.id);
  assert.equal(
    await readSavedContent(documentStatePath(imported.id)),
    markdown,
    "imported Markdown must be stored verbatim without a generated heading",
  );

  const tree = await client.request("/api/tree");
  assert.ok(tree.body.documents.some((item) => item.id === imported.id));

  const invalidContent = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Bad import", content: 42 },
  });
  assert.equal(invalidContent.status, 400);

  const tooLong = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Too long", content: "a".repeat(1_000_001) },
  });
  assert.equal(tooLong.status, 400);

  const emptyResponse = await client.request("/api/documents", {
    method: "POST",
    body: { title: "", content: "" },
  });
  assert.equal(emptyResponse.status, 201);
  assert.equal(emptyResponse.body.document.title, "Untitled document");
  assert.equal(await readSavedContent(documentStatePath(emptyResponse.body.document.id)), "");
});

test("folders nest, reject cycles, and cascade delete documents and Yjs state", async () => {
  const { client } = await registerUser(createClient(), "folders");

  const root = (
    await client.request("/api/folders", {
      method: "POST",
      body: { name: "Root", parentId: null },
    })
  ).body.folder;
  const child = (
    await client.request("/api/folders", {
      method: "POST",
      body: { name: "Child", parentId: root.id },
    })
  ).body.folder;
  const grandchild = (
    await client.request("/api/folders", {
      method: "POST",
      body: { name: "Grandchild", parentId: child.id },
    })
  ).body.folder;

  assert.equal(child.parentId, root.id);
  assert.equal(grandchild.parentId, child.id);

  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Deep doc", folderId: grandchild.id },
    })
  ).body.document;
  const stateFile = documentStatePath(document.id);
  await fs.access(stateFile);

  const missingParent = await client.request("/api/folders", {
    method: "POST",
    body: { name: "Orphan", parentId: randomUUID() },
  });
  assert.equal(missingParent.status, 400);

  const cycle = await client.request(`/api/folders/${root.id}`, {
    method: "PATCH",
    body: { parentId: grandchild.id },
  });
  assert.equal(cycle.status, 400);
  assert.match(cycle.body.error, /inside itself|subfolder/i);

  const selfCycle = await client.request(`/api/folders/${child.id}`, {
    method: "PATCH",
    body: { parentId: child.id },
  });
  assert.equal(selfCycle.status, 400);

  const loose = (
    await client.request("/api/folders", {
      method: "POST",
      body: { name: "Loose", parentId: null },
    })
  ).body.folder;
  const movedFolder = await client.request(`/api/folders/${loose.id}`, {
    method: "PATCH",
    body: { parentId: root.id },
  });
  assert.equal(movedFolder.status, 200);
  assert.equal(movedFolder.body.folder.parentId, root.id);

  const deleted = await client.request(`/api/folders/${root.id}`, {
    method: "DELETE",
  });
  assert.equal(deleted.status, 204);

  const tree = await client.request("/api/tree");
  assert.equal(tree.status, 200);
  const folderIds = new Set(tree.body.folders.map((folder) => folder.id));
  assert.equal(folderIds.has(root.id), false);
  assert.equal(folderIds.has(child.id), false);
  assert.equal(folderIds.has(grandchild.id), false);
  assert.equal(folderIds.has(loose.id), false);
  assert.equal(tree.body.documents.some((item) => item.id === document.id), false);

  assert.equal((await client.request(`/api/documents/${document.id}`)).status, 404);
  await assert.rejects(
    fs.access(stateFile),
    "cascade delete should remove the document's Yjs state",
  );
});

test("document access controls trees, reads, mutations, and live collaboration", async () => {
  const { client: ownerClient, user: owner } = await registerUser(createClient(), "access-owner");
  const { client: guestClient, user: guest } = await registerUser(createClient(), "access-guest");

  const created = await ownerClient.request("/api/documents", {
    method: "POST",
    body: { title: "Restricted notes", visibility: "restricted" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const document = created.body.document;
  assert.equal(document.visibility, "restricted");
  assert.equal(document.canManage, true);

  const ownerTree = await ownerClient.request("/api/tree");
  assert.ok(ownerTree.body.documents.some((item) => item.id === document.id));

  const hiddenTree = await guestClient.request("/api/tree");
  assert.equal(hiddenTree.body.documents.some((item) => item.id === document.id), false);
  assert.equal((await guestClient.request(`/api/documents/${document.id}`)).status, 404);

  const blockedSocket = new WebSocket(`${wsBaseUrl}/collab/${document.id}`, {
    headers: { Cookie: guestClient.jar.header() },
  });
  const blockedClose = await waitForSocketClose(blockedSocket);
  assert.equal(blockedClose.code, 4404);

  const initialAccess = await ownerClient.request(`/api/documents/${document.id}/access`);
  assert.equal(initialAccess.status, 200);
  assert.equal(initialAccess.body.access.visibility, "restricted");
  assert.equal(initialAccess.body.access.ownerId, owner.id);
  assert.equal(initialAccess.body.access.canManage, true);
  assert.deepEqual(initialAccess.body.access.userIds, []);
  assert.ok(initialAccess.body.access.users.some((item) => item.id === guest.id));
  for (const listed of initialAccess.body.access.users) assertUserShape(listed);

  const granted = await ownerClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [guest.id] },
  });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.deepEqual(granted.body.access.userIds, [guest.id]);

  const sharedTree = await guestClient.request("/api/tree");
  assert.ok(sharedTree.body.documents.some((item) => item.id === document.id));

  const fetched = await guestClient.request(`/api/documents/${document.id}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.document.canManage, false);

  const manage = await guestClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "workspace", userIds: [] },
  });
  assert.equal(manage.status, 403);

  assert.equal(
    (await guestClient.request(`/api/documents/${document.id}`, { method: "DELETE" })).status,
    403,
  );

  let guestCollab = null;
  try {
    guestCollab = await new CollabClient(document.id, guestClient.jar.header()).connect();
    assert.equal(guestCollab.content, "# Restricted notes\n\n");

    const revoked = await ownerClient.request(`/api/documents/${document.id}/access`, {
      method: "PATCH",
      body: { visibility: "restricted", userIds: [] },
    });
    assert.equal(revoked.status, 200);

    const revokedClose = await withTimeout(
      guestCollab.closed,
      5000,
      "collaboration close after access removal",
    );
    assert.equal(revokedClose.code, 4403);
    await guestCollab.close();
    guestCollab = null;

    assert.equal((await guestClient.request(`/api/documents/${document.id}`)).status, 404);
    assert.equal(
      (await guestClient.request("/api/tree")).body.documents.some(
        (item) => item.id === document.id,
      ),
      false,
    );
  } finally {
    if (guestCollab) await guestCollab.close();
  }

  const opened = await ownerClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "workspace", userIds: [] },
  });
  assert.equal(opened.status, 200);
  assert.ok(
    (await guestClient.request("/api/tree")).body.documents.some(
      (item) => item.id === document.id,
    ),
  );
  assert.equal((await guestClient.request(`/api/documents/${document.id}`)).status, 200);
});

test("session sweep keeps healthy collaboration sockets connected", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "sweep-owner");
  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Sweep probe" },
    })
  ).body.document;

  const first = await new CollabClient(document.id, ownerClient.jar.header()).connect();
  const second = await new CollabClient(document.id, ownerClient.jar.header()).connect();
  try {
    // This suite runs the server with a 2-second sweep interval. The sweep
    // used to read `token` off the Set of controlled client ids stored in
    // room.conns instead of the session record in room.users, so every open
    // socket looked session-less and was closed with 4401 "Session ended" on
    // the first sweep — 30 seconds after connecting in production.
    await delay(5000);

    assert.equal(first.ws.readyState, WebSocket.OPEN, "first socket survived the sweep");
    assert.equal(second.ws.readyState, WebSocket.OPEN, "second socket survived the sweep");

    // A connection that survived also still carries traffic.
    first.doc.getText("content").insert(0, "still here ");
    await withTimeout(
      (async () => {
        while (!second.content.startsWith("still here ")) await delay(50);
      })(),
      5000,
      "edits still sync between clients after the sweep",
    );
  } finally {
    await first.close();
    await second.close();
  }
});

test("workspace search matches titles and text, respects access, and follows live edits", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "search-owner");
  const { client: guestClient } = await registerUser(createClient(), "search-guest");

  const shared = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: {
        title: "Project budget",
        content: "Quarterly forecast for the pipeline, reviewed in November.",
      },
    })
  ).body.document;
  const privateDoc = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: {
        title: "Private notes",
        visibility: "restricted",
        content: "A pipeline note only the owner can read.",
      },
    })
  ).body.document;

  const search = (client, term) =>
    client.request(`/api/search?q=${encodeURIComponent(term)}`);
  const resultIds = (response) => response.body.results.map((item) => item.id);

  const ownerHits = await search(ownerClient, "pipeline");
  assert.equal(ownerHits.status, 200);
  assert.deepEqual(new Set(resultIds(ownerHits)), new Set([shared.id, privateDoc.id]));
  assert.ok(
    ownerHits.body.results.every((item) => item.matchType === "content"),
    "both documents matched through their text",
  );
  assert.match(ownerHits.body.results[0].snippet, /pipeline/i);

  const guestHits = await search(guestClient, "pipeline");
  assert.equal(guestHits.status, 200);
  assert.deepEqual(resultIds(guestHits), [shared.id], "search only returns accessible documents");

  const titleHit = await search(ownerClient, "budget");
  assert.equal(titleHit.status, 200);
  assert.deepEqual(resultIds(titleHit), [shared.id]);
  assert.equal(titleHit.body.results[0].matchType, "title");

  const everyTerm = await search(ownerClient, "budget pipeline");
  assert.equal(everyTerm.status, 200);
  assert.deepEqual(resultIds(everyTerm), [shared.id], "every term has to match");

  assert.equal((await ownerClient.request("/api/search")).status, 400);
  assert.equal((await search(ownerClient, "   ")).status, 400);
  assert.equal((await search(ownerClient, "x".repeat(201))).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/search?q=pipeline`)).status, 401);

  const collab = new CollabClient(shared.id, ownerClient.jar.header());
  try {
    await collab.connect();
    const text = collab.doc.getText("content");
    collab.doc.transact(() => {
      text.insert(text.length, "Additions noted during editing.\n");
    });
    await waitFor(
      async () => {
        const hits = await search(ownerClient, "noted during editing");
        return hits.status === 200 && resultIds(hits).includes(shared.id);
      },
      { label: "search index after a live edit" },
    );
  } finally {
    await collab.close();
  }

  const deleted = await ownerClient.request(`/api/documents/${shared.id}`, { method: "DELETE" });
  assert.equal(deleted.status, 204);
  assert.deepEqual(resultIds(await search(ownerClient, "pipeline")), [privateDoc.id]);
});

test("search ranks by relevance, matches partial words, and treats a term as text", async () => {
  const { client } = await registerUser(createClient(), "search-ranking");
  const marker = `rankwalk${Date.now().toString(36)}`;
  const resultIds = (response) => response.body.results.map((item) => item.id);

  // Created in this order on purpose: recency alone would put the shallow document
  // first, so the assertion below only holds if the ranking is what ordered them.
  const dense = (
    await client.request("/api/documents", {
      method: "POST",
      body: {
        title: "Ranking dense document",
        content: `${marker} ${marker} ${marker} ${marker} ${marker} ${marker} ${marker} ${marker}`,
      },
    })
  ).body.document;
  const shallow = (
    await client.request("/api/documents", {
      method: "POST",
      body: {
        title: "Ranking shallow document",
        content: `A single ${marker} mention, surrounded by enough text that this document is clearly the longer of the two.`,
      },
    })
  ).body.document;

  const ranked = await client.request(`/api/search?q=${encodeURIComponent(marker)}`);
  assert.equal(ranked.status, 200);
  assert.deepEqual(resultIds(ranked), [dense.id, shallow.id], "the denser match is ranked first");

  const snippet = ranked.body.results[0].snippet;
  assert.ok(snippet.includes(marker), "the snippet still contains the matched term");
  assert.ok(!snippet.includes("["), "the snippet stays plain text for the client to highlight");

  const partial = await client.request(`/api/search?q=${encodeURIComponent(marker.slice(0, 6))}`);
  assert.equal(partial.status, 200);
  assert.deepEqual(resultIds(partial), [dense.id, shallow.id], "a partial word matches as the user types");

  // Terms are quoted as phrases, so a term that is FTS5 syntax is matched as text
  // instead of being parsed as query syntax.
  const literal = (
    await client.request("/api/documents", {
      method: "POST",
      body: {
        title: "Ranking syntax document",
        content: `The literal call signal(turn) is matched as text, not as an operator.`,
      },
    })
  ).body.document;
  const syntaxHit = await client.request(`/api/search?q=${encodeURIComponent("signal(turn)")}`);
  assert.equal(syntaxHit.status, 200, "a term with parentheses is not parsed as query syntax");
  assert.deepEqual(resultIds(syntaxHit), [literal.id]);

  // Nothing matchable in a query matches nothing, rather than the whole workspace.
  const punctuation = await client.request(`/api/search?q=${encodeURIComponent("..")}`);
  assert.equal(punctuation.status, 200);
  assert.deepEqual(punctuation.body.results, [], "a query of punctuation alone matches nothing");

  const control = await client.request(`/api/search?q=${encodeURIComponent("a\u0000b")}`);
  assert.equal(control.status, 200, "a control character is not parsed as query syntax");
  assert.deepEqual(control.body.results, []);
});

test("the search index follows a document through rename, folder deletion and deletion", async () => {
  const { client } = await registerUser(createClient(), "search-index-walk");
  const bodyTerm = `indexwalk${Date.now().toString(36)}`;
  const titleTerm = `titlewalk${Date.now().toString(36)}`;
  const search = (term) => client.request(`/api/search?q=${encodeURIComponent(term)}`);
  const resultIds = (response) => response.body.results.map((item) => item.id);
  const indexedRows = (documentId) => {
    const database = new DatabaseSync(path.join(dataDir, "margin.db"), { readOnly: true });
    try {
      return database
        .prepare("SELECT COUNT(*) AS count FROM document_search WHERE document_id = ?")
        .get(documentId).count;
    } finally {
      database.close();
    }
  };

  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Index walk document", content: `Text containing ${bodyTerm}.` },
    })
  ).body.document;
  assert.deepEqual(resultIds(await search(bodyTerm)), [document.id]);

  // The new term is in no other place, so finding it proves the rename refreshed
  // the index row rather than the text.
  await client.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { title: `${titleTerm} renamed title` },
  });
  const renamed = await search(titleTerm);
  assert.equal(renamed.status, 200);
  assert.deepEqual(resultIds(renamed), [document.id], "the index row carries the renamed title");
  assert.equal(renamed.body.results[0].matchType, "title");

  // An FTS5 table gets no ON DELETE CASCADE from documents, so the folder deletion
  // path has to remove the index row itself.
  const folder = (
    await client.request("/api/folders", {
      method: "POST",
      body: { name: "Index walk folder" },
    })
  ).body.folder;
  const nested = (
    await client.request("/api/documents", {
      method: "POST",
      body: {
        title: "Index walk nested document",
        folderId: folder.id,
        content: `Text containing ${bodyTerm} nested here.`,
      },
    })
  ).body.document;
  assert.deepEqual(
    new Set(resultIds(await search(bodyTerm))),
    new Set([document.id, nested.id]),
    "both documents are indexed",
  );

  const removed = await client.request(`/api/folders/${folder.id}`, { method: "DELETE" });
  assert.equal(removed.status, 204);
  assert.deepEqual(resultIds(await search(bodyTerm)), [document.id]);
  assert.equal(indexedRows(nested.id), 0, "the index row is removed with the document");

  await client.request(`/api/documents/${document.id}`, { method: "DELETE" });
  assert.deepEqual(resultIds(await search(bodyTerm)), []);
  assert.equal(indexedRows(document.id), 0, "the index row is removed with the document");
});

test("an older database with the plain search table is rebuilt as an index at boot", async () => {
  const first = await launchServer();
  let second = null;
  try {
    const registered = await fetch(`${first.url}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "search-legacy", password: PASSWORD }),
    });
    assert.equal(registered.status, 201);
    const cookie = registered.headers.getSetCookie()[0].split(";")[0];
    const run = Date.now().toString(36);
    const titleTerm = `titlesole${run}`;
    const migratedTerm = `rowswalk${run}`;
    const decodedTerm = `statefile${run}`;

    const searchHeaders = { Cookie: cookie };
    const createDocument = async (title, content) => {
      const response = await fetch(`${first.url}/api/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...searchHeaders },
        body: JSON.stringify({ title, content }),
      });
      assert.equal(response.status, 201);
      return (await response.json()).document;
    };

    const migratedText = `Legacy row text with ${migratedTerm}.`;
    const decodedText = `Text with ${decodedTerm}.`;
    const migrated = await createDocument(
      `Legacy document with ${titleTerm}`,
      "Stored text is not in the legacy row.",
    );
    const decoded = await createDocument("Legacy document with no index row", decodedText);

    await first.stop({ removeData: false });

    // Rewrite the database as the first revision left it: a plain table holding text,
    // and nothing at all for a document written before that table existed. The copied
    // text is deliberately different from what the state file holds, so finding it
    // can only come from the copied row.
    const database = new DatabaseSync(path.join(first.dataDir, "margin.db"));
    try {
      database.exec("DROP TABLE document_search");
      database.exec(
        `CREATE TABLE document_search (
           document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
           content TEXT NOT NULL DEFAULT ''
         )`,
      );
      database
        .prepare("INSERT INTO document_search (document_id, content) VALUES (?, ?)")
        .run(migrated.id, migratedText);
    } finally {
      database.close();
    }

    second = await launchServer({ dataDir: first.dataDir });
    const searchFrom = async (term) => {
      const response = await fetch(`${second.url}/api/search?q=${encodeURIComponent(term)}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(response.status, 200);
      return (await response.json()).results.map((item) => item.id);
    };

    // The plain table could not answer for a title, so the rebuilt index takes
    // titles from the stored documents, and a document with no row at all is
    // decoded from its state file.
    assert.deepEqual(await searchFrom(titleTerm), [migrated.id], "titles are part of the index");
    assert.deepEqual(await searchFrom(migratedTerm), [migrated.id], "the copied rows still match");
    assert.deepEqual(
      await searchFrom(decodedTerm),
      [decoded.id],
      "a document with no row is indexed at boot",
    );
  } finally {
    await second?.stop({ removeData: false });
    await first.stop();
  }
});

test("creating a restricted document can invite existing people immediately", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "invite-owner");
  const { client: guestClient, user: guest } = await registerUser(createClient(), "invite-guest");

  const created = await ownerClient.request("/api/documents", {
    method: "POST",
    body: {
      title: "Invite at creation",
      visibility: "restricted",
      userIds: [guest.id],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const document = created.body.document;
  assert.equal(document.visibility, "restricted");

  const guestTree = await guestClient.request("/api/tree");
  assert.ok(guestTree.body.documents.some((item) => item.id === document.id));
  assert.equal((await guestClient.request(`/api/documents/${document.id}`)).status, 200);

  const access = await ownerClient.request(`/api/documents/${document.id}/access`);
  assert.deepEqual(access.body.access.userIds, [guest.id]);
});

test("tree marks restricted items that only the caller can access", async () => {
  assert.ok(adminSession, "the bootstrap admin should have been created");
  const { client: adminClient } = adminSession;
  const { client: guestClient, user: guest } = await registerUser(
    createClient(),
    "sole-access-guest",
  );

  const document = (
    await adminClient.request("/api/documents", {
      method: "POST",
      body: { title: "Sole document", visibility: "restricted" },
    })
  ).body.document;
  const folder = (
    await adminClient.request("/api/folders", {
      method: "POST",
      body: { name: "Sole folder", parentId: null, visibility: "restricted" },
    })
  ).body.folder;

  const adminTree = await adminClient.request("/api/tree");
  assert.equal(
    adminTree.body.documents.find((item) => item.id === document.id).soleAccess,
    true,
  );
  assert.equal(
    adminTree.body.folders.find((item) => item.id === folder.id).soleAccess,
    true,
  );

  // A restricted item owned by a non-admin is private to its owner as well,
  // even though administrators could still open it.
  const guestDocument = (
    await guestClient.request("/api/documents", {
      method: "POST",
      body: { title: "Guest document", visibility: "restricted" },
    })
  ).body.document;
  const guestTree = await guestClient.request("/api/tree");
  assert.equal(
    guestTree.body.documents.find((item) => item.id === guestDocument.id).soleAccess,
    true,
  );

  // Inviting someone clears sole access for the owner and for the invitee,
  // since both accounts can reach the item.
  await adminClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [guest.id] },
  });
  await adminClient.request(`/api/folders/${folder.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [guest.id] },
  });
  const sharedAdminTree = await adminClient.request("/api/tree");
  const sharedGuestTree = await guestClient.request("/api/tree");
  for (const tree of [sharedAdminTree, sharedGuestTree]) {
    assert.equal(
      tree.body.documents.find((item) => item.id === document.id).soleAccess,
      false,
    );
    assert.equal(tree.body.folders.find((item) => item.id === folder.id).soleAccess, false);
  }

  // Revoking the invitations restores sole access for the owner.
  await adminClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [] },
  });
  await adminClient.request(`/api/folders/${folder.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [] },
  });
  const restoredTree = await adminClient.request("/api/tree");
  assert.equal(
    restoredTree.body.documents.find((item) => item.id === document.id).soleAccess,
    true,
  );
  assert.equal(
    restoredTree.body.folders.find((item) => item.id === folder.id).soleAccess,
    true,
  );

  // Making the document workspace-visible clears the flag.
  await adminClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "workspace", userIds: [] },
  });
  const workspaceTree = await adminClient.request("/api/tree");
  assert.equal(
    workspaceTree.body.documents.find((item) => item.id === document.id).soleAccess,
    false,
  );
});

test("only document owners can move files", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "move-owner");
  const { client: guestClient } = await registerUser(createClient(), "move-guest");

  const folder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Move target", parentId: null },
    })
  ).body.folder;
  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Owner file" },
    })
  ).body.document;

  const denied = await guestClient.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { folderId: folder.id },
  });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /owner can move/i);

  const moved = await ownerClient.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { folderId: folder.id },
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.document.folderId, folder.id);
});

test("pins are per account, move to the top when re-pinned, and go with the document", async () => {
  const { client: ownerClient, user: owner } = await registerUser(createClient(), "pin-owner");
  const { client: guestClient } = await registerUser(createClient(), "pin-guest");

  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Pinned file" },
    })
  ).body.document;
  const other = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Second file" },
    })
  ).body.document;

  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedIds, []);
  assert.equal(
    (await ownerClient.request(`/api/documents/${document.id}/pin`, { method: "POST" })).status,
    204,
  );
  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedIds, [document.id]);

  // The pin belongs to the account that set it, and a workspace document can be
  // pinned by anyone who can open it rather than only by its owner.
  assert.deepEqual((await guestClient.request("/api/tree")).body.pinnedIds, []);
  assert.equal(
    (await guestClient.request(`/api/documents/${other.id}/pin`, { method: "POST" })).status,
    204,
  );
  assert.deepEqual((await guestClient.request("/api/tree")).body.pinnedIds, [other.id]);

  // Pinning again keeps a single row and lifts the document to the top.
  await delay(5);
  await ownerClient.request(`/api/documents/${other.id}/pin`, { method: "POST" });
  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedIds, [
    other.id,
    document.id,
  ]);

  // Renaming leaves the pin where it is.
  await ownerClient.request(`/api/documents/${document.id}`, {
    method: "PATCH",
    body: { title: "Renamed file" },
  });
  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedIds, [
    other.id,
    document.id,
  ]);

  // Unpinning removes only that document.
  assert.equal(
    (await ownerClient.request(`/api/documents/${document.id}/pin`, { method: "DELETE" })).status,
    204,
  );
  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedIds, [other.id]);

  // A document the account cannot open cannot be pinned either.
  const restricted = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Private file", visibility: "restricted" },
    })
  ).body.document;
  const denied = await guestClient.request(`/api/documents/${restricted.id}/pin`, {
    method: "POST",
  });
  assert.equal(denied.status, 404);

  // The tree filter would hide a stale row anyway, so the cascade is counted
  // in the database where it is actually observable.
  const ownerPinRows = () => {
    const database = new DatabaseSync(path.join(dataDir, "margin.db"), { readOnly: true });
    try {
      return database
        .prepare("SELECT COUNT(*) AS count FROM user_document_pins WHERE user_id = ?")
        .get(owner.id).count;
    } finally {
      database.close();
    }
  };

  assert.equal(ownerPinRows(), 1);
  await ownerClient.request(`/api/documents/${other.id}`, { method: "DELETE" });
  assert.equal(ownerPinRows(), 0);
});

test("folder pins are per account, respect access, and go with the folder", async () => {
  const { client: ownerClient, user: owner } = await registerUser(createClient(), "fpin-owner");
  const { client: guestClient } = await registerUser(createClient(), "fpin-guest");

  const folder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Pinned folder", parentId: null },
    })
  ).body.folder;
  const privateFolder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Private folder", parentId: null, visibility: "restricted" },
    })
  ).body.folder;

  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedFolderIds, []);
  assert.equal(
    (await ownerClient.request(`/api/folders/${folder.id}/pin`, { method: "POST" })).status,
    204,
  );
  assert.deepEqual((await ownerClient.request("/api/tree")).body.pinnedFolderIds, [folder.id]);

  // A folder the account cannot open cannot be pinned either.
  const denied = await guestClient.request(`/api/folders/${privateFolder.id}/pin`, {
    method: "POST",
  });
  assert.equal(denied.status, 404);

  // A workspace folder can be pinned by anyone who can open it, not only by
  // its owner, and the pin is still that account's own.
  assert.equal(
    (await guestClient.request(`/api/folders/${folder.id}/pin`, { method: "POST" })).status,
    204,
  );
  assert.deepEqual((await guestClient.request("/api/tree")).body.pinnedFolderIds, [folder.id]);

  const ownerPinRows = () => {
    const database = new DatabaseSync(path.join(dataDir, "margin.db"), { readOnly: true });
    try {
      return database
        .prepare("SELECT COUNT(*) AS count FROM user_folder_pins WHERE user_id = ?")
        .get(owner.id).count;
    } finally {
      database.close();
    }
  };

  assert.equal(ownerPinRows(), 1);
  await ownerClient.request(`/api/folders/${folder.id}`, { method: "DELETE" });
  assert.equal(ownerPinRows(), 0);
});

test("folder permissions constrain descendants and document invite lists", async () => {
  const { client: ownerClient, user: owner } = await registerUser(
    createClient(),
    "folder-acl-owner",
  );
  const { client: aliceClient, user: alice } = await registerUser(
    createClient(),
    "folder-acl-alice",
  );
  const { client: bobClient, user: bob } = await registerUser(
    createClient(),
    "folder-acl-bob",
  );

  const folder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Restricted folder", parentId: null },
    })
  ).body.folder;
  assert.equal(folder.visibility, "workspace");
  assert.equal(folder.canManage, true);

  const restricted = await ownerClient.request(`/api/folders/${folder.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [alice.id] },
  });
  assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
  assert.equal(restricted.body.access.visibility, "restricted");
  assert.deepEqual(restricted.body.access.userIds, [alice.id]);

  const aliceFolders = (await aliceClient.request("/api/tree")).body.folders;
  const aliceFolder = aliceFolders.find((item) => item.id === folder.id);
  assert.ok(aliceFolder);
  assert.equal(aliceFolder.canManage, false);
  assert.equal(
    (await bobClient.request("/api/tree")).body.folders.some(
      (item) => item.id === folder.id,
    ),
    false,
  );
  assert.equal((await bobClient.request(`/api/folders/${folder.id}/access`)).status, 404);
  assert.equal(
    (
      await aliceClient.request(`/api/folders/${folder.id}/access`, {
        method: "PATCH",
        body: { visibility: "workspace", userIds: [] },
      })
    ).status,
    403,
  );

  const child = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Child folder", parentId: folder.id },
    })
  ).body.folder;
  assert.equal(
    (await bobClient.request("/api/tree")).body.folders.some(
      (item) => item.id === child.id,
    ),
    false,
  );
  assert.equal(
    (
      await bobClient.request("/api/folders", {
        method: "POST",
        body: { name: "Forbidden child", parentId: folder.id },
      })
    ).status,
    404,
  );

  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Inherited document", folderId: folder.id },
    })
  ).body.document;
  assert.equal(document.visibility, "inherit");
  assert.equal(
    (await bobClient.request("/api/tree")).body.documents.some(
      (item) => item.id === document.id,
    ),
    false,
  );
  assert.equal((await bobClient.request(`/api/documents/${document.id}`)).status, 404);
  assert.equal(
    (
      await bobClient.request("/api/documents", {
        method: "POST",
        body: { title: "Forbidden document", folderId: folder.id },
      })
    ).status,
    404,
  );

  const accessibleDocument = await aliceClient.request(`/api/documents/${document.id}`);
  assert.equal(accessibleDocument.status, 200);
  assert.equal(accessibleDocument.body.document.canManage, false);

  const documentAccess = await ownerClient.request(
    `/api/documents/${document.id}/access`,
  );
  assert.equal(documentAccess.status, 200);
  assert.ok(documentAccess.body.access.users.some((user) => user.id === alice.id));
  assert.equal(
    documentAccess.body.access.users.some((user) => user.id === bob.id),
    false,
    "document invite list must only contain people with folder access",
  );

  assert.equal(
    (
      await ownerClient.request(`/api/documents/${document.id}/access`, {
        method: "PATCH",
        body: { visibility: "restricted", userIds: [bob.id] },
      })
    ).status,
    400,
    "someone outside the folder cannot be invited to the document",
  );

  const aliceOnly = await ownerClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [alice.id] },
  });
  assert.equal(aliceOnly.status, 200);
  assert.equal((await aliceClient.request(`/api/documents/${document.id}`)).status, 200);
  assert.equal((await bobClient.request(`/api/documents/${document.id}`)).status, 404);

  const everyone = await ownerClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "workspace", userIds: [alice.id] },
  });
  assert.equal(everyone.status, 200);
  assert.equal(
    (await bobClient.request("/api/tree")).body.documents.some(
      (item) => item.id === document.id,
    ),
    false,
    "everyone in a restricted folder still excludes people outside the folder",
  );

  const bobGranted = await ownerClient.request(`/api/folders/${folder.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [alice.id, bob.id] },
  });
  assert.equal(bobGranted.status, 200);
  const bobTree = await bobClient.request("/api/tree");
  assert.ok(bobTree.body.folders.some((item) => item.id === folder.id));
  assert.ok(bobTree.body.folders.some((item) => item.id === child.id));
  assert.ok(bobTree.body.documents.some((item) => item.id === document.id));
  assert.equal((await bobClient.request(`/api/documents/${document.id}`)).status, 200);

  const childRestricted = await ownerClient.request(`/api/folders/${child.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [alice.id] },
  });
  assert.equal(childRestricted.status, 200);
  assert.equal(
    (await bobClient.request("/api/tree")).body.folders.some(
      (item) => item.id === child.id,
    ),
    false,
  );

  const inheritedAgain = await ownerClient.request(
    `/api/documents/${document.id}/access`,
    {
      method: "PATCH",
      body: { visibility: "inherit", userIds: [] },
    },
  );
  assert.equal(inheritedAgain.status, 200);

  const adminTree = await adminSession.client.request("/api/tree");
  assert.ok(adminTree.body.folders.some((item) => item.id === folder.id));
  assert.ok(adminTree.body.documents.some((item) => item.id === document.id));

  let bobCollab = null;
  try {
    bobCollab = await new CollabClient(document.id, bobClient.jar.header()).connect();
    const revoked = await ownerClient.request(`/api/folders/${folder.id}/access`, {
      method: "PATCH",
      body: { visibility: "restricted", userIds: [alice.id] },
    });
    assert.equal(revoked.status, 200);
    const closed = await withTimeout(
      bobCollab.closed,
      5000,
      "folder access removal closes collaboration",
    );
    assert.equal(closed.code, 4403);
    await bobCollab.close();
    bobCollab = null;
  } finally {
    if (bobCollab) await bobCollab.close();
  }

  const afterRevoke = await bobClient.request("/api/tree");
  assert.equal(
    afterRevoke.body.folders.some((item) => item.id === folder.id),
    false,
  );
  assert.equal(
    afterRevoke.body.documents.some((item) => item.id === document.id),
    false,
  );
  assert.equal(owner.id, folder.createdBy);
});

test("workspace events notify live clients and document deletion closes collaboration", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "event-owner");
  const { client: guestClient } = await registerUser(createClient(), "event-guest");

  const controller = new AbortController();
  let collab = null;
  let streamText = "";
  try {
    const events = await fetch(`${baseUrl}/api/workspace/events`, {
      headers: { Cookie: guestClient.jar.header() },
      signal: controller.signal,
    });
    assert.equal(events.status, 200, "workspace events should stream");
    assert.match(events.headers.get("content-type"), /^text\/event-stream/);

    const reader = events.body.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          streamText += decoder.decode(value, { stream: true });
        }
      } catch {
        // Aborted at the end of the test.
      }
    })();

    const created = await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Live event document" },
    });
    assert.equal(created.status, 201);
    const document = created.body.document;

    await waitFor(
      () =>
        streamText.includes('"reason":"document-created"') &&
        streamText.includes(document.id),
      { label: "document-created workspace event" },
    );

    collab = await new CollabClient(document.id, guestClient.jar.header()).connect();
    assert.equal(
      (await ownerClient.request(`/api/documents/${document.id}`, { method: "DELETE" }))
        .status,
      204,
    );

    await waitFor(
      () =>
        streamText.includes('"reason":"document-deleted"') &&
        streamText.includes(document.id),
      { label: "document-deleted workspace event" },
    );
    const closed = await withTimeout(
      collab.closed,
      5000,
      "collaboration close after document deletion",
    );
    assert.equal(closed.code, 4404);
    await collab.close();
    collab = null;
    controller.abort();
    await pump;
  } finally {
    controller.abort();
    if (collab) await collab.close();
  }
});

test("folders containing documents owned by someone else are protected from deletion", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "folder-owner");
  const { client: memberClient } = await registerUser(createClient(), "folder-member");

  const folder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Shared folder", parentId: null },
    })
  ).body.folder;
  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Owner document", folderId: folder.id },
    })
  ).body.document;

  const denied = await memberClient.request(`/api/folders/${folder.id}`, {
    method: "DELETE",
  });
  assert.equal(denied.status, 403);
  assert.equal((await ownerClient.request(`/api/tree`)).body.documents.some((item) => item.id === document.id), true);

  assert.equal(
    (await ownerClient.request(`/api/folders/${folder.id}`, { method: "DELETE" })).status,
    204,
  );
});

test("document images upload, enforce access, and are deleted with the document", async () => {
  const { client: ownerClient, user: owner } = await registerUser(createClient(), "image-owner");
  const { client: guestClient, user: guest } = await registerUser(createClient(), "image-guest");

  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Image document", visibility: "restricted" },
    })
  ).body.document;

  const uploaded = await ownerClient.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png", "X-File-Name": "tiny.png" },
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const image = uploaded.body.image;
  assert.match(
    image.url,
    new RegExp(`^/api/documents/${document.id}/images/[0-9a-f-]+\\.png$`),
  );
  assert.equal(image.contentType, "image/png");
  assert.equal(image.size, TINY_PNG.length);

  const imageFile = path.join(dataDir, "images", document.id, `${image.id}.png`);
  await fs.access(imageFile);

  const served = await fetch(`${baseUrl}${image.url}`, {
    headers: { Cookie: ownerClient.jar.header() },
  });
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type"), /^image\/png/);
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), TINY_PNG);

  const hidden = await fetch(`${baseUrl}${image.url}`, {
    headers: { Cookie: guestClient.jar.header() },
  });
  assert.equal(hidden.status, 404);

  const forbiddenUpload = await guestClient.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(forbiddenUpload.status, 404);

  const invalid = await ownerClient.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: Buffer.from("not really an image"),
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(invalid.status, 415);

  const granted = await ownerClient.request(`/api/documents/${document.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [guest.id] },
  });
  assert.equal(granted.status, 200);

  const shared = await fetch(`${baseUrl}${image.url}`, {
    headers: { Cookie: guestClient.jar.header() },
  });
  assert.equal(shared.status, 200);

  assert.equal(
    (
      await ownerClient.request(`/api/documents/${document.id}`, { method: "DELETE" })
    ).status,
    204,
  );
  await assert.rejects(fs.access(imageFile), "deleting a document should remove its images");
  assert.equal(document.createdBy, owner.id);
});

test("unreferenced uploaded images are removed after document edits", async () => {
  const { client } = await registerUser(createClient(), "image-cleanup");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Cleanup document" },
    })
  ).body.document;

  const uploaded = await client.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const image = uploaded.body.image;
  const imageFile = path.join(dataDir, "images", document.id, `${image.id}.png`);
  const stateFile = documentStatePath(document.id);
  const cookie = client.jar.header();

  let collab = null;
  try {
    collab = await new CollabClient(document.id, cookie).connect();
    const text = collab.doc.getText("content");
    collab.doc.transact(() => {
      text.insert(text.length, `![tiny](${image.url})\n`);
    });
    await waitFor(
      async () => (await readSavedContent(stateFile)).includes(image.url),
      { label: "image reference save" },
    );

    collab.doc.transact(() => {
      text.delete(0, text.length);
    });
    await waitFor(
      async () => !(await readSavedContent(stateFile)).includes(image.url),
      { label: "image reference removal save" },
    );

    await waitFor(
      async () => {
        const response = await fetch(`${baseUrl}${image.url}`, {
          headers: { Cookie: cookie },
        });
        return response.status === 404;
      },
      { timeout: 12_000, interval: 150, label: "unreferenced image cleanup" },
    );
    await assert.rejects(fs.access(imageFile));
  } finally {
    if (collab) await collab.close();
  }
});

test("workspace endpoints require a session and unknown API routes are JSON 404s", async () => {
  const client = createClient();

  const tree = await client.request("/api/tree");
  assert.equal(tree.status, 401);
  assert.deepEqual(tree.body, { error: "Not signed in" });

  const create = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Sneaky" },
  });
  assert.equal(create.status, 401);

  const users = await client.request("/api/users");
  assert.equal(users.status, 401);

  const remove = await client.request(`/api/folders/${randomUUID()}`, {
    method: "DELETE",
  });
  assert.equal(remove.status, 401);

  const logout = await client.request("/api/auth/logout", { method: "POST" });
  assert.equal(logout.status, 401);
  assert.deepEqual(logout.body, { error: "Not signed in" });

  const unknown = await client.request("/api/does-not-exist");
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { error: "Not found" });

  const badJson = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"username":',
  });
  assert.equal(badJson.status, 400);
  const badJsonBody = await badJson.json();
  assert.equal(badJsonBody.error, "Invalid JSON body.");
  assert.equal("stack" in badJsonBody, false);
});

test("logout deletes the session", async () => {
  const { client } = await registerUser(createClient(), "logout");
  const token = client.jar.get("margin_session");
  assert.ok(token);

  const logout = await client.request("/api/auth/logout", { method: "POST" });
  assert.equal(logout.status, 204);
  assert.equal(client.jar.get("margin_session"), undefined);

  const clearedCookie = logout.headers
    .getSetCookie()
    .find((value) => value.startsWith("margin_session="));
  assert.ok(clearedCookie);
  assert.match(clearedCookie, /margin_session=;/);

  const staleClient = createClient();
  staleClient.jar.set("margin_session", token);
  const me = await staleClient.request("/api/auth/me");
  assert.equal(me.status, 401);
});

test("unauthenticated collaboration upgrades close with 4401", async () => {
  const { client } = await registerUser(createClient(), "ws-anon");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Private notes" },
    })
  ).body.document;

  const socket = new WebSocket(`${wsBaseUrl}/collab/${document.id}`);
  const closed = await waitForSocketClose(socket);
  assert.equal(closed.code, 4401);
  assert.match(closed.reason, /signed in/i);
});

test("unknown documents close collaboration with 4404", async () => {
  const { client } = await registerUser(createClient(), "ws-missing");
  const socket = new WebSocket(`${wsBaseUrl}/collab/${randomUUID()}`, {
    headers: { Cookie: client.jar.header() },
  });
  const closed = await waitForSocketClose(socket);
  assert.equal(closed.code, 4404);
});

test("collaboration syncs content, relays awareness, and flushes on disconnect", async () => {
  const { client, user } = await registerUser(createClient(), "collab");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Collab doc" },
    })
  ).body.document;
  const stateFile = documentStatePath(document.id);
  const cookie = client.jar.header();

  let primary = null;
  let observer = null;
  let reloaded = null;

  try {
    primary = await new CollabClient(document.id, cookie).connect();
    assert.equal(primary.content, "# Collab doc\n\n");

    const primaryText = primary.doc.getText("content");
    primary.doc.transact(() => {
      primaryText.insert(primaryText.length, "First line from primary.\n");
    });

    await waitFor(
      async () => (await readSavedContent(stateFile)).includes("First line from primary."),
      { label: "debounced Yjs save" },
    );

    observer = await new CollabClient(document.id, cookie).connect();
    assert.match(observer.content, /First line from primary\./);

    primary.awareness.setLocalState({
      user: { id: user.id, username: user.username, color: user.color },
    });
    await waitFor(
      () =>
        observer.awareness.getStates().get(primary.doc.clientID)?.user?.username ===
        user.username,
      { label: "awareness relay" },
    );

    const departingClientId = primary.doc.clientID;
    await primary.close();
    primary = null;

    await waitFor(
      () => !observer.awareness.getStates().has(departingClientId),
      { label: "awareness removal" },
    );

    const observerText = observer.doc.getText("content");
    observer.doc.transact(() => {
      observerText.insert(observerText.length, "Flushed on last disconnect.\n");
    });
    await observer.close();
    observer = null;

    await waitFor(
      async () =>
        (await readSavedContent(stateFile)).includes("Flushed on last disconnect."),
      { label: "flush on last disconnect" },
    );

    reloaded = await new CollabClient(document.id, cookie).connect();
    assert.match(reloaded.content, /First line from primary\./);
    assert.match(reloaded.content, /Flushed on last disconnect\./);
  } finally {
    if (primary) await primary.close();
    if (observer) await observer.close();
    if (reloaded) await reloaded.close();
  }
});

test("security headers and cross-origin writes are enforced", async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("referrer-policy"), "no-referrer");
  assert.match(health.headers.get("permissions-policy") ?? "", /camera=\(\)/);
  assert.match(health.headers.get("cache-control") ?? "", /no-store/);

  const { client } = await registerUser(createClient(), "csrf");
  const blocked = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Cross origin" },
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(blocked.status, 403);

  const allowed = await client.request("/api/documents", {
    method: "POST",
    body: { title: "Same origin" },
    headers: { Origin: new URL(baseUrl).origin },
  });
  assert.equal(allowed.status, 201);

  const secureLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: (await registerUser(createClient(), "secure")).username, password: PASSWORD },
    headers: { "X-Forwarded-Proto": "https" },
  });
  assert.equal(secureLogin.status, 200);
  const cookies =
    typeof secureLogin.headers.getSetCookie === "function"
      ? secureLogin.headers.getSetCookie()
      : [secureLogin.headers.get("set-cookie")];
  assert.ok(cookies.some((cookie) => /;\s*Secure/i.test(cookie)));
});

test("the origin check accepts a proxied write only when the proxy reports the public host", async () => {
  const { client } = await registerUser(createClient(), "proxy-origin");
  const port = new URL(baseUrl).port;

  // nginx forwards Host as $host, which drops the public port, so the Origin a
  // browser sends can no longer be matched. This is the request that produced
  // "Cross-origin request blocked." when registering.
  const strippedPort = await proxiedRequest("/api/documents", {
    body: { title: "Lost port" },
    cookie: client.jar.header(),
    host: "proxy.internal",
    origin: `http://proxy.internal:${port}`,
  });
  assert.equal(strippedPort.status, 403);

  const reportedHost = await proxiedRequest("/api/documents", {
    body: { title: "Reported host" },
    cookie: client.jar.header(),
    host: "proxy.internal",
    forwardedHost: `proxy.internal:${port}`,
    origin: `http://proxy.internal:${port}`,
  });
  assert.equal(reportedHost.status, 201);
});

test("repeated login failures are rate limited", async () => {
  const { client, username } = await registerUser(createClient(), "throttle");

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await client.request("/api/auth/login", {
      method: "POST",
      body: { username, password: "wrong-password" },
    });
    assert.equal(response.status, 401);
  }

  const blocked = await client.request("/api/auth/login", {
    method: "POST",
    body: { username, password: PASSWORD },
  });
  assert.equal(blocked.status, 429);

  const other = await registerUser(createClient(), "throttle-other");
  const otherLogin = await createClient().request("/api/auth/login", {
    method: "POST",
    body: { username: other.username, password: other.password },
  });
  assert.equal(otherLogin.status, 200);
});

test("signing out closes live collaboration sockets", async () => {
  const { client } = await registerUser(createClient(), "logout-ws");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Logout socket" },
    })
  ).body.document;

  const collab = await new CollabClient(document.id, client.jar.header()).connect();
  try {
    assert.equal(
      (await client.request("/api/auth/logout", { method: "POST" })).status,
      204,
    );
    const closed = await withTimeout(
      collab.closed,
      5000,
      "logout closes the collaboration socket",
    );
    assert.equal(closed.code, 4401);
    assert.equal((await client.request("/api/auth/me")).status, 401);
  } finally {
    await collab.close();
  }
});

test("collaboration upgrades reject foreign origins", async () => {
  const { client } = await registerUser(createClient(), "ws-origin");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Origin document" },
    })
  ).body.document;

  assert.equal(
    await tryUpgrade(document.id, client.jar.header(), "https://evil.example"),
    403,
  );
  assert.equal(
    await tryUpgrade(document.id, client.jar.header(), new URL(baseUrl).origin),
    "open",
  );
});

test("folder owners cannot re-share folders containing documents owned by others", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "acl-owner");
  const { client: memberClient, user: memberUser } = await registerUser(
    createClient(),
    "acl-member",
  );

  const folder = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Shared folder", parentId: null },
    })
  ).body.folder;
  const document = (
    await memberClient.request("/api/documents", {
      method: "POST",
      body: { title: "Member document", folderId: folder.id },
    })
  ).body.document;

  const deniedAccess = await ownerClient.request(`/api/folders/${folder.id}/access`, {
    method: "PATCH",
    body: { visibility: "restricted", userIds: [] },
  });
  assert.equal(deniedAccess.status, 403);

  const parent = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Other parent", parentId: null },
    })
  ).body.folder;
  const deniedMove = await ownerClient.request(`/api/folders/${folder.id}`, {
    method: "PATCH",
    body: { parentId: parent.id },
  });
  assert.equal(deniedMove.status, 403);

  const renamed = await ownerClient.request(`/api/folders/${folder.id}`, {
    method: "PATCH",
    body: { name: "Renamed folder" },
  });
  assert.equal(renamed.status, 200);

  const adminAccess = await adminSession.client.request(
    `/api/folders/${folder.id}/access`,
    {
      method: "PATCH",
      body: { visibility: "restricted", userIds: [] },
    },
  );
  assert.equal(adminAccess.status, 200);
  assert.equal(document.createdBy, memberUser.id);
});

test("folder deletion protects subfolders owned by others", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "sub-owner");
  const { client: memberClient } = await registerUser(createClient(), "sub-member");

  const parent = (
    await ownerClient.request("/api/folders", {
      method: "POST",
      body: { name: "Parent folder", parentId: null },
    })
  ).body.folder;
  const child = (
    await memberClient.request("/api/folders", {
      method: "POST",
      body: { name: "Member subfolder", parentId: parent.id },
    })
  ).body.folder;

  const denied = await ownerClient.request(`/api/folders/${parent.id}`, {
    method: "DELETE",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    (await memberClient.request(`/api/folders/${child.id}/access`)).status,
    200,
  );

  assert.equal(
    (
      await adminSession.client.request(`/api/folders/${parent.id}`, {
        method: "DELETE",
      })
    ).status,
    204,
  );
  assert.equal(
    (await memberClient.request(`/api/folders/${child.id}/access`)).status,
    404,
  );
});

test("folder nesting stops before SQLite's cascade limit", async () => {
  const { client } = await registerUser(createClient(), "deep");
  let parentId = null;
  let rootId = null;
  let created = 0;
  let rejected = false;

  for (let level = 0; level < 70; level += 1) {
    const response = await client.request("/api/folders", {
      method: "POST",
      body: { name: `Level ${level}`, parentId },
    });
    if (response.status === 201) {
      parentId = response.body.folder.id;
      rootId ??= parentId;
      created += 1;
      continue;
    }
    assert.equal(response.status, 400);
    assert.match(response.body.error, /nested at most/i);
    rejected = true;
    break;
  }

  assert.equal(rejected, true);
  assert.equal(created, 65);
  assert.equal(
    (await client.request(`/api/folders/${rootId}`, { method: "DELETE" })).status,
    204,
  );
});

test("workspace events omit resources the listener cannot see", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "sse-owner");
  const { client: guestClient } = await registerUser(createClient(), "sse-guest");

  const controller = new AbortController();
  let streamText = "";
  try {
    const events = await fetch(`${baseUrl}/api/workspace/events`, {
      headers: { Cookie: guestClient.jar.header() },
      signal: controller.signal,
    });
    assert.equal(events.status, 200);
    const reader = events.body.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          streamText += decoder.decode(value, { stream: true });
        }
      } catch {
        // Aborted at the end of the test.
      }
    })();

    const restricted = await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Secret document", visibility: "restricted", userIds: [] },
    });
    assert.equal(restricted.status, 201);
    await delay(500);
    assert.equal(
      streamText.includes(restricted.body.document.id),
      false,
      "restricted document ids must not be broadcast",
    );

    const shared = await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Shared document" },
    });
    assert.equal(shared.status, 201);
    await waitFor(() => streamText.includes(shared.body.document.id), {
      label: "visible document event",
    });

    controller.abort();
    await pump;
  } finally {
    controller.abort();
  }
});

test("orphan image uploads are cleaned up without a document edit", async () => {
  const { client } = await registerUser(createClient(), "orphan-image");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Orphan image document" },
    })
  ).body.document;

  const uploaded = await client.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const imageFile = path.join(
    dataDir,
    "images",
    document.id,
    `${uploaded.body.image.id}.png`,
  );
  await fs.access(imageFile);

  await waitFor(
    async () => {
      try {
        await fs.access(imageFile);
        return false;
      } catch {
        return true;
      }
    },
    { timeout: 12_000, interval: 250, label: "orphan image cleanup" },
  );
});

test("presence identity is tied to the authenticated account", async () => {
  const { client: ownerClient, user: owner } = await registerUser(createClient(), "presence-owner");
  const { client: guestClient, user: guest } = await registerUser(createClient(), "presence-guest");
  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Presence document" },
    })
  ).body.document;

  const spoof = await new CollabClient(document.id, guestClient.jar.header()).connect();
  let observer = null;
  try {
    spoof.awareness.setLocalState({
      user: {
        id: owner.id,
        username: owner.username,
        name: owner.username,
        color: "#000000",
      },
    });

    observer = await new CollabClient(document.id, ownerClient.jar.header()).connect();
    await waitFor(
      () => {
        const states = [...observer.awareness.getStates().values()];
        const relayed = states.find((state) => state.user?.id === guest.id);
        return (
          relayed?.user?.username === guest.username &&
          relayed?.user?.color !== "#000000" &&
          !states.some((state) => state.user?.id === owner.id)
        );
      },
      { label: "presence identity rewrite" },
    );
  } finally {
    if (observer) await observer.close();
    await spoof.close();
  }
});

test("demoting an administrator closes their collaboration sockets", async () => {
  const { client, user } = await registerUser(createClient(), "demote");
  assert.equal(
    (
      await adminSession.client.request(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        body: { isAdmin: true },
      })
    ).status,
    200,
  );

  const document = (
    await adminSession.client.request("/api/documents", {
      method: "POST",
      body: { title: "Admin document", visibility: "restricted" },
    })
  ).body.document;

  const collab = await new CollabClient(document.id, client.jar.header()).connect();
  try {
    assert.equal(
      (
        await adminSession.client.request(`/api/admin/users/${user.id}`, {
          method: "PATCH",
          body: { isAdmin: false },
        })
      ).status,
      200,
    );
    const closed = await withTimeout(
      collab.closed,
      5000,
      "demotion closes the collaboration socket",
    );
    assert.equal(closed.code, 4403);
  } finally {
    await collab.close();
  }
});

test("oversized collaboration updates are rejected", async () => {
  const { client } = await registerUser(createClient(), "oversize");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Oversize document" },
    })
  ).body.document;

  const collab = await new CollabClient(document.id, client.jar.header()).connect();
  try {
    const text = collab.doc.getText("content");
    collab.doc.transact(() => {
      text.insert(0, "x".repeat(3 * 1024 * 1024));
    });
    const closed = await withTimeout(
      collab.closed,
      5000,
      "oversized update closes the socket",
    );
    assert.equal(closed.code, 1009);
  } finally {
    await collab.close();
  }
});

test("per-document image storage is capped", async () => {
  const { client } = await registerUser(createClient(), "image-quota");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Image quota document" },
    })
  ).body.document;

  for (let index = 0; index < 50; index += 1) {
    const uploaded = await client.request(`/api/documents/${document.id}/images`, {
      method: "POST",
      rawBody: TINY_PNG,
      headers: { "Content-Type": "image/png" },
    });
    assert.equal(uploaded.status, 201);
  }

  const overLimit = await client.request(`/api/documents/${document.id}/images`, {
    method: "POST",
    rawBody: TINY_PNG,
    headers: { "Content-Type": "image/png" },
  });
  assert.equal(overLimit.status, 413);
  assert.match(overLimit.body.error, /image storage limit/i);
});

test("owners control public sharing and public routes respect the toggle", async () => {
  const { client: ownerClient } = await registerUser(createClient(), "share-owner");
  const { client: guestClient } = await registerUser(createClient(), "share-guest");
  const content = "# Public notes\n\nAnyone can read this document.\n";
  const document = (
    await ownerClient.request("/api/documents", {
      method: "POST",
      body: { title: "Public notes", content },
    })
  ).body.document;

  assert.equal(
    (await guestClient.request(`/api/documents/${document.id}/share`)).status,
    403,
  );
  assert.equal(
    (
      await guestClient.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: true },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await adminSession.client.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: true },
      })
    ).status,
    403,
    "administrators who do not own the document cannot share it",
  );

  const initial = await ownerClient.request(`/api/documents/${document.id}/share`);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.share.enabled, false);
  assert.equal(initial.body.share.url, `/s/doc/${document.id}`);

  const invalid = await ownerClient.request(`/api/documents/${document.id}/share`, {
    method: "PATCH",
    body: { enabled: "yes" },
  });
  assert.equal(invalid.status, 400);

  const publicBefore = await fetch(`${baseUrl}/api/public/documents/${document.id}`);
  assert.equal(publicBefore.status, 404);

  const enabled = await ownerClient.request(`/api/documents/${document.id}/share`, {
    method: "PATCH",
    body: { enabled: true },
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.share.enabled, true);

  const published = await fetch(`${baseUrl}/api/public/documents/${document.id}`);
  assert.equal(published.status, 200);
  const publishedBody = await published.json();
  assert.equal(publishedBody.document.title, "Public notes");
  assert.equal(publishedBody.document.id, document.id);
  assert.equal(publishedBody.content, content);
  assert.equal("createdBy" in publishedBody.document, false);

  const publicPage = await fetch(`${baseUrl}/s/doc/${document.id}`);
  assert.equal(publicPage.status, 200);
  assert.match(publicPage.headers.get("content-type"), /^text\/html/);
  assert.match(await publicPage.text(), /<div id="root"><\/div>/);

  const uploaded = await ownerClient.request(
    `/api/documents/${document.id}/images`,
    {
      method: "POST",
      rawBody: TINY_PNG,
      headers: { "Content-Type": "image/png" },
    },
  );
  assert.equal(uploaded.status, 201);
  const publicImage = await fetch(`${baseUrl}${uploaded.body.image.url}`);
  assert.equal(publicImage.status, 200);

  const disabled = await ownerClient.request(`/api/documents/${document.id}/share`, {
    method: "PATCH",
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.share.enabled, false);

  assert.equal(
    (await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status,
    404,
  );
  assert.equal(
    (await fetch(`${baseUrl}${uploaded.body.image.url}`)).status,
    404,
  );
});

// --- Security regression tests -------------------------------------------------

/** Starts an extra server process (own port, optional data dir) for config-specific tests. */
async function launchServer({ dataDir: existingDir = null, env = {} } = {}) {
  const dir = existingDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "margin-api-extra-")));
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  let output = "";

  const proc = spawn(process.execPath, ["server/index.js"], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(port),
      DATA_DIR: dir,
      COOKIE_SECURE: "false",
      TRUST_PROXY: "false",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => (output += chunk));
  proc.stderr.on("data", (chunk) => (output += chunk));

  const deadline = Date.now() + 15_000;
  let healthy = false;
  while (Date.now() < deadline && !healthy) {
    if (proc.exitCode !== null) throw new Error(`Extra server exited early.\n${output}`);
    try {
      healthy = (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(500) })).ok;
    } catch {
      await delay(100);
    }
  }
  if (!healthy) {
    proc.kill("SIGKILL");
    throw new Error(`Extra server did not become healthy.\n${output}`);
  }

  return {
    url,
    dataDir: dir,
    async stop({ removeData = true } = {}) {
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((resolve) => proc.once("exit", resolve));
        proc.kill("SIGTERM");
        await Promise.race([exited, delay(6000)]);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      }
      if (removeData) await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

async function openEventStream(url, cookie) {
  const controller = new AbortController();
  const response = await fetch(`${url}/api/workspace/events`, {
    headers: { Cookie: cookie },
    signal: controller.signal,
  });
  assert.equal(response.status, 200, "workspace events should stream");
  const reader = response.body.getReader();
  const ended = (async () => {
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) return "ended";
      }
    } catch {
      return "aborted";
    }
  })();
  return { ended, abort: () => controller.abort() };
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

test("session tokens are stored hashed, never as usable bearer tokens", async () => {
  const { client, user } = await registerUser(createClient(), "hashed-session");
  const rawToken = client.jar.get("margin_session");
  assert.ok(rawToken, "the session cookie should be set");

  const database = new DatabaseSync(path.join(dataDir, "margin.db"), { readOnly: true });
  try {
    const rows = database.prepare("SELECT token FROM sessions WHERE user_id = ?").all(user.id);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token, rawToken, "the raw cookie value must not be stored");
    assert.equal(rows[0].token, sha256Hex(rawToken));

    // A leaked row must not be replayable as a login.
    const replay = await createClient().request("/api/auth/me", {
      headers: { Cookie: `margin_session=${rows[0].token}` },
    });
    assert.equal(replay.status, 401);
  } finally {
    database.close();
  }

  assert.equal((await client.request("/api/auth/me")).status, 200);
  assert.equal((await client.request("/api/auth/logout", { method: "POST" })).status, 204);
  assert.equal((await client.request("/api/auth/me")).status, 401);
});

test("sessions stored as raw tokens by older versions keep working and get hashed on boot", async () => {
  const first = await launchServer();
  let second = null;
  try {
    const client = createClient();
    const registered = await fetch(`${first.url}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "legacy-user", password: PASSWORD }),
    });
    assert.equal(registered.status, 201);
    const { user } = await registered.json();
    await first.stop({ removeData: false });

    const legacyToken = "legacy-raw-token-0123456789-abcdefghijklmnop";
    const database = new DatabaseSync(path.join(first.dataDir, "margin.db"));
    try {
      database
        .prepare(
          "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        )
        .run(legacyToken, user.id, Date.now(), Date.now() + 60_000);
    } finally {
      database.close();
    }

    second = await launchServer({ dataDir: first.dataDir });
    const me = await fetch(`${second.url}/api/auth/me`, {
      headers: { Cookie: `margin_session=${legacyToken}` },
    });
    assert.equal(me.status, 200, "existing sign-ins must survive the upgrade");

    const check = new DatabaseSync(path.join(first.dataDir, "margin.db"), { readOnly: true });
    try {
      const tokens = check.prepare("SELECT token FROM sessions").all().map((row) => row.token);
      assert.ok(tokens.includes(sha256Hex(legacyToken)));
      assert.equal(tokens.includes(legacyToken), false, "the raw token must be gone");
    } finally {
      check.close();
    }
    void client;
  } finally {
    await second?.stop({ removeData: false });
    await first.stop();
  }
});

test("COOKIE_SECURE=true marks session cookies Secure even when the proxy hides HTTPS", async () => {
  const server = await launchServer({ env: { COOKIE_SECURE: "true", TRUST_PROXY: "true" } });
  try {
    // The bundled nginx reports X-Forwarded-Proto: http for every request, even
    // when TLS is terminated one hop further out.
    const headers = { "Content-Type": "application/json", "X-Forwarded-Proto": "http" };
    const registered = await fetch(`${server.url}/api/auth/register`, {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "secure-cookie", password: PASSWORD }),
    });
    assert.equal(registered.status, 201);
    assert.ok(
      registered.headers.getSetCookie().some((cookie) => /;\s*Secure/i.test(cookie)),
      "registration cookie must be Secure",
    );

    const login = await fetch(`${server.url}/api/auth/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "secure-cookie", password: PASSWORD }),
    });
    assert.equal(login.status, 200);
    const cookies = login.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => /;\s*Secure/i.test(cookie)), "login cookie must be Secure");
    assert.ok(cookies.every((cookie) => /;\s*HttpOnly/i.test(cookie)));
  } finally {
    await server.stop();
  }
});

test("workspace event streams end when their session is revoked", async () => {
  const { client } = await registerUser(createClient(), "sse-logout");
  const stream = await openEventStream(baseUrl, client.jar.header());
  try {
    assert.equal((await client.request("/api/auth/logout", { method: "POST" })).status, 204);
    assert.equal(await withTimeout(stream.ended, 3000, "stream to close after logout"), "ended");
  } finally {
    stream.abort();
  }

  const managedName = uniqueUsername("sse-managed");
  const created = await adminSession.client.request("/api/admin/users", {
    method: "POST",
    body: { username: managedName, password: PASSWORD },
  });
  assert.equal(created.status, 201);
  const managed = createClient();
  assert.equal(
    (
      await managed.request("/api/auth/login", {
        method: "POST",
        body: { username: managedName, password: PASSWORD },
      })
    ).status,
    200,
  );
  // The account leaves its temporary password behind before opening any feed.
  const managedSetup = await managed.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "managed-own-pass-1" },
  });
  assert.equal(managedSetup.status, 200);
  const managedStream = await openEventStream(baseUrl, managed.jar.header());
  try {
    const reset = await adminSession.client.request(`/api/admin/users/${created.body.user.id}`, {
      method: "PATCH",
      body: { password: "reset-by-admin-789" },
    });
    assert.equal(reset.status, 200);
    assert.equal(
      await withTimeout(managedStream.ended, 3000, "stream to close after password reset"),
      "ended",
    );
  } finally {
    managedStream.abort();
  }
});

test("workspace event streams re-check their session on every heartbeat", async () => {
  const server = await launchServer({ env: { MARGIN_SSE_HEARTBEAT_MS: "150" } });
  let stream = null;
  try {
    const registered = await fetch(`${server.url}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "heartbeat-user", password: PASSWORD }),
    });
    assert.equal(registered.status, 201);
    const cookie = registered.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    stream = await openEventStream(server.url, cookie);
    // Revoke the session behind the application's back, as expiry would.
    const database = new DatabaseSync(path.join(server.dataDir, "margin.db"));
    try {
      database.exec("DELETE FROM sessions");
    } finally {
      database.close();
    }
    assert.equal(
      await withTimeout(stream.ended, 5000, "stream to close once the session is gone"),
      "ended",
    );
  } finally {
    stream?.abort();
    await server.stop();
  }
});

test("deleting an account does not leave its documents publicly shared", async () => {
  const name = uniqueUsername("share-deleted");
  const created = await adminSession.client.request("/api/admin/users", {
    method: "POST",
    body: { username: name, password: PASSWORD },
  });
  assert.equal(created.status, 201);
  const owner = createClient();
  assert.equal(
    (
      await owner.request("/api/auth/login", {
        method: "POST",
        body: { username: name, password: PASSWORD },
      })
    ).status,
    200,
  );
  // The admin-created account replaces its temporary password before use.
  const ownerSetup = await owner.request("/api/auth/password", {
    method: "POST",
    body: { currentPassword: PASSWORD, newPassword: "share-own-pass-1" },
  });
  assert.equal(ownerSetup.status, 200);

  const document = (
    await owner.request("/api/documents", {
      method: "POST",
      body: { title: "Was public", content: "# Was public\n" },
    })
  ).body.document;
  assert.equal(
    (
      await owner.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: true },
      })
    ).status,
    200,
  );
  assert.equal((await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status, 200);

  assert.equal(
    (
      await adminSession.client.request(`/api/admin/users/${created.body.user.id}`, {
        method: "DELETE",
      })
    ).status,
    204,
  );

  assert.equal(
    (await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status,
    404,
    "the public link must not outlive the owner who created it",
  );
  const transferred = await adminSession.client.request(`/api/documents/${document.id}`);
  assert.equal(transferred.status, 200, "the administrator keeps the document");
  const share = await adminSession.client.request(`/api/documents/${document.id}/share`);
  assert.equal(share.body.share.enabled, false);
});

test("owners can still revoke a public link after losing access to the document", async () => {
  const { client: folderOwner } = await registerUser(createClient(), "revoke-folder");
  const { client: author } = await registerUser(createClient(), "revoke-author");
  const { client: outsider } = await registerUser(createClient(), "revoke-outsider");

  const folder = (
    await folderOwner.request("/api/folders", {
      method: "POST",
      body: { name: "Soon restricted", parentId: null },
    })
  ).body.folder;
  const document = (
    await author.request("/api/documents", {
      method: "POST",
      body: { title: "Shared then hidden", folderId: folder.id },
    })
  ).body.document;
  assert.equal(
    (
      await author.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: true },
      })
    ).status,
    200,
  );

  // An administrator locks the folder down; the author can no longer open the document.
  assert.equal(
    (
      await adminSession.client.request(`/api/folders/${folder.id}/access`, {
        method: "PATCH",
        body: { visibility: "restricted", userIds: [] },
      })
    ).status,
    200,
  );
  assert.equal((await author.request(`/api/documents/${document.id}`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status, 200);

  // People who never owned it still learn nothing about it.
  assert.equal((await outsider.request(`/api/documents/${document.id}/share`)).status, 404);
  assert.equal(
    (
      await outsider.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: false },
      })
    ).status,
    404,
  );
  assert.equal((await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status, 200);

  const status = await author.request(`/api/documents/${document.id}/share`);
  assert.equal(status.status, 200);
  assert.equal(status.body.share.enabled, true);
  const revoked = await author.request(`/api/documents/${document.id}/share`, {
    method: "PATCH",
    body: { enabled: false },
  });
  assert.equal(revoked.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/public/documents/${document.id}`)).status, 404);
});

test("concurrent image uploads cannot exceed the per-document cap", async () => {
  const { client } = await registerUser(createClient(), "image-race");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Image race document" },
    })
  ).body.document;

  const results = await Promise.all(
    Array.from({ length: 80 }, () =>
      client.request(`/api/documents/${document.id}/images`, {
        method: "POST",
        rawBody: TINY_PNG,
        headers: { "Content-Type": "image/png" },
      }),
    ),
  );
  const accepted = results.filter((result) => result.status === 201).length;
  const rejected = results.filter((result) => result.status === 413).length;
  assert.equal(accepted, 50, `expected exactly 50 stored images, saw ${accepted}`);
  assert.equal(accepted + rejected, 80, "every request must be either stored or rejected");

  const database = new DatabaseSync(path.join(dataDir, "margin.db"), { readOnly: true });
  try {
    const { count } = database
      .prepare("SELECT COUNT(*) AS count FROM document_images WHERE document_id = ?")
      .get(document.id);
    assert.equal(count, 50);
  } finally {
    database.close();
  }
});

test("the share status endpoint reports a link that is already public", async () => {
  const { client } = await registerUser(createClient(), "share-status");
  const document = (
    await client.request("/api/documents", {
      method: "POST",
      body: { title: "Status check" },
    })
  ).body.document;

  assert.equal(
    (await client.request(`/api/documents/${document.id}/share`)).body.share.enabled,
    false,
  );
  assert.equal(
    (
      await client.request(`/api/documents/${document.id}/share`, {
        method: "PATCH",
        body: { enabled: true },
      })
    ).status,
    200,
  );

  // Reopening the dialog must show the link as on, not silently claim it is private.
  const reopened = await client.request(`/api/documents/${document.id}/share`);
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.share.enabled, true);

  // The extra column must never leak through ordinary document payloads.
  const fetched = await client.request(`/api/documents/${document.id}`);
  assert.equal("publicShare" in fetched.body.document, false);
  assert.equal("public_share" in fetched.body.document, false);
});
