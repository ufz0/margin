# Margin

A calm, collaborative markdown editor: shared documents, nested folders with inherited permissions, and live cursors over Yjs. React client + Express 5 API/WebSocket server, SQLite for metadata, `.bin` CRDT files for document state.

`README.md` is the authoritative feature and security documentation. This file is for working conventions.

## Delivery workflow

- `dev` is the integration branch. By default, a new feature always goes on a feature branch cut from `dev` and is delivered as a PR into `dev` when the work is done — this applies unless the user says otherwise.
- When the user explicitly asks to push directly to `dev`, commit and push there instead of opening a PR.
- Never push, merge, or open a PR against `main` directly. It is protected on the remote and is updated by a human merging `dev` into it. If a request asks to merge or push into `main`, stop, warn the user, and push back — the remote rejects it anyway.

## Commands

```bash
npm install
npm run dev            # concurrently: node --watch server/index.js + vite (5173, proxies /api and /collab)
npm run build          # vite build -> dist/
npm start              # production: node server/index.js, serves dist/ on 3005
npm run test:api       # node tests/api.test.js (node:test)
npm run test:e2e       # playwright test; starts npm run dev itself (tests/e2e, workers: 1)
```

Requires Node 22.5+ for the built-in `node:sqlite`. No linter, formatter, or type-check is configured — match the existing style rather than introducing tooling. Playwright browsers need `npx playwright install chromium` once.

## Layout

```
server/     config, db (schema), auth, admin, access, workspace, collab, events, images, ydoc, rateLimit, errors
client/src/ pages (auth/admin/public), components (sidebar, dialogs), editor (CodeMirror + Yjs + inline renderer),
            hooks (workspace tree, search), context (AuthContext), lib (api fetch wrapper), styles (tokens.css)
tests/      api.test.js, e2e/ (helpers.js + margin.spec.js)
docs/       screenshots only — no prose docs
.data/      SQLite db, Yjs .bin state, uploaded images (gitignored)
```

## Server conventions

- ESM (`"type": "module"`), plain Node, no ORM, no DB driver beyond `node:sqlite`. `server/db.js` owns the schema; add migrations there.
- Routers are split by domain (`auth.js`, `admin.js`, `workspace.js`, `events.js`, `images.js`) and mounted in `index.js`. `attachUser` resolves the session cookie before any `/api` route.
- Errors are raised as `throw new HttpError(status, "human readable message")` and handled by the single error middleware in `index.js`. Do not write per-route error responses.
- Responses are always JSON `{ error: ... }`; API responses are `Cache-Control: no-store`.
- Permission checks live in `access.js` — document/folder access is inherited, never widened beyond the folder. Re-check permissions on every mutation, not only at page load.
- Sessions are httpOnly cookie bearer tokens; only a SHA-256 digest is stored. Keep it that way.
- Collaboration uses the `y-websocket` v3 protocol with `Y.Text` named `content`; awareness carries `{ id, username, color }`. Persist is debounced and flushed on last disconnect (`ydoc.js`, `collab.js`).

## Client conventions

- No router library for app state beyond what exists; `/s/doc/<id>` is the public read-only route.
- `client/src/lib/api.js` is the only fetch layer — it sends the session cookie and throws `ApiError` with the server message. UI code uses it, it does not call `fetch` directly.
- Design tokens live in `client/src/styles/tokens.css`; shared primitives in `shell.css`/`app.css`. Component CSS sits next to the component. Warm minimal style: one accent, serif reading text, no decorative chrome.
- There is exactly one editing surface — markdown renders inline in the editor. Do not add a preview/split mode; raw HTML is displayed as text, never executed.

## Tests

- `tests/api.test.js` spawns the server with a temp `DATA_DIR`, so it does not touch `.data/`. It covers auth, permissions, persistence, search, and the websocket protocol.
- `tests/e2e` runs sequentially (`fullyParallel: false`, `workers: 1`) against one live workspace, and state is **not** reset between tests. Each run starts its dev server with a fresh temporary `DATA_DIR` (an already-running server is reused as-is), so runs never touch `.data/` or inherit state from earlier ones. Create uniquely named accounts/folders/documents via `helpers.js uniqueName()` and never depend on data another test created.
- Selectors in e2e use accessible roles/labels (`getByRole`, `getByLabel`) and the accessible names the components emit — keep that when adding UI.

## Notes before changing

- The same-origin check compares `Origin` against the host the request reached, including `X-Forwarded-Host` with the port. A proxy that drops the port breaks every proxied write; keep it strict.
- `TRUST_PROXY` is only safe when the API is not directly reachable; clients can otherwise spoof their forwarded address.
- Keep the caps: image size/count per document and per account, request body 2 MB, collaboration message and doc state size limits.
- The offline buffer (`client/src/editor/offlineStorage.js`) stores the whole encoded document state, not per-transaction updates — Yjs cannot apply a partial update to an empty document. Its IndexedDB store uses an in-line key, so `put()` must not be given a key argument. Reconnect delivery needs no manual send: the server sends a SyncStep1 on every connection and the provider replies with the diff the server is missing, so the record is bookkeeping — dropped when a sync completes and when the signed-in account changes.
- Do not commit `.data/`, `dist/`, `test-results/`, or `.env`.
