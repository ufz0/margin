# Margin

A calm, collaborative markdown editor. Shared documents, nested folders, and live cursors that
show exactly who is writing where.

![Two people editing the same document, with Bob's named cursor visible](docs/screenshot-collaboration.png)

## What it does

- **Accounts** — register or sign in with a username and password. Sessions are httpOnly cookies.
- **Account menu** — the account button in the bottom-left shows your username, role and join date
  and opens **Manage account**: set a profile picture, change your username, change your password
  (your other sessions are signed out), or delete your account. Deleting transfers the folders and
  documents you created to the workspace owner and makes your shared documents private again. The
  workspace owner — the first account — cannot delete their own account.
- **Profile pictures** — a PNG, JPEG, GIF or WebP up to 5 MB, one file per account, shown wherever
  your identity is, including live cursors. Without one the generated colored-initials circle is
  used.
- **Workspace admin** — the first account becomes the administrator. Admins can turn self-signup
  on or off, create accounts, change passwords, promote or demote other admins, and disable or
  delete accounts. Accounts created by an admin start on a temporary password and must change it
  at their first sign-in.
- **Shared workspace** — everyone sees the folders and documents they have access to.
- **Folder permissions** — folders can be restricted to specific people. Documents inherit their
  folder’s permissions and can narrow them, but can never include people outside the folder.
  Restricted items show a lock in the sidebar, turning red when you are the only one with access.
- **Folders and documents** — create, rename, move, and delete both from the sidebar; arbitrary
  nesting with cycle protection. Right-click the sidebar to create items in place.
- **Resizable sidebar** — drag the edge of the sidebar (or focus the divider and use the arrow
  keys) to change its width; the width is remembered across reloads. Double-click the divider to
  reset it.
- **Workspace search** — the search bar at the top of the sidebar matches titles and text in every
  document you can access, orders the results by relevance with the closest match first, matches a
  partial word while you are typing, shows where each match is, and opens the document when clicked.
  Press `/` to jump to the field and Escape to clear it.
- **Document access** — choose “everyone with folder access” or “only people I choose” and pick the
  people while creating a document, then adjust invitations from the access control in the top
  right.
- **Public sharing** — the owner can publish a read-only `/s/doc/<id>` link that works without an
  account. Only the owner can create or revoke it.
- **Markdown download** — save the current document as a `.md` file from the top bar.
- **Markdown import** — drag `.md` files from your computer onto the sidebar to import them as
  documents; drop one on a folder to file it there.
- **Images** — drop or paste an image to upload it with the document, or write a remote image as a
  Markdown link by hand. Uploaded images are cleaned up when their Markdown reference is removed.
- **Realtime editing** — Yjs CRDTs merge concurrent edits without conflicts. Changes are persisted
  server-side and survive reconnects.
- **Offline editing** — the editor keeps working when the connection drops. Edits are buffered in the
  browser per document, so closing or reloading the page still restores them, and the normal sync
  carries them to the server once the connection returns. The status in the top right shows when
  changes are held only on this device.
- **Live workspace** — folder, document and permission changes appear in every open tab without a
  refresh. Deleted documents close automatically for everyone who has them open.
- **Live presence** — teammate avatars, usernames, colored selections, and a named caret at every
  remote cursor. A name fades when your own caret is right beside it, so it stops covering the line
  above.
- **Rendered markdown** — headings, emphasis, links, lists, tasks, tables, images and code render in
  place. No preview pane; the rendered document is the editor.
- **Light and dark** — warm paper theme in both, follows the system by default with a manual toggle.

### Rendering model

There is one editing surface. Markdown blocks render inline while you write. Inline formatting
markers appear only on the line being edited; block markers (headings, lists, quotes, code fences)
appear only when the caret is at the start of that line. Tables appear as real tables; click one to
edit its Markdown source, then click outside to render it again. Images are the exception: they stay
pictures wherever the cursor is, and clicking one selects its Markdown so a single Backspace takes
the whole reference with it. No Write/Split/Preview switch.

## Quick start

Requires Node 22.5+ (built-in `node:sqlite`; developed on Node 26).

```bash
npm install
npm run dev
```

Open http://localhost:5173 and create the first account. That account becomes the workspace
administrator. Further accounts can be created from **Admin settings** (click your name in the
bottom-left) when self-signup is enabled, or directly by an administrator when it is disabled.

To try collaboration, open the workspace in two browsers and sign in with two of the accounts.
Both cursors and usernames are visible while editing.

| Rendered editor | Dark |
| --- | --- |
| ![Rendered markdown editor](docs/screenshot-light.png) | ![Dark mode](docs/screenshot-dark.png) |

The sign-in screen is at [`docs/screenshot-auth.png`](docs/screenshot-auth.png), admin settings at
[`docs/screenshot-admin.png`](docs/screenshot-admin.png), and the phone layout at
[`docs/screenshot-mobile.png`](docs/screenshot-mobile.png). A longer rendered document with lists,
tasks and code is at [`docs/screenshot-markdown.png`](docs/screenshot-markdown.png), and the rendered
table view is at [`docs/screenshot-table.png`](docs/screenshot-table.png).

Documents shared with a public link open read-only at `/s/doc/<id>`:

![Public read-only view](docs/screenshot-public.png)

## Docker

The included Compose setup runs two services: a production frontend served by nginx and the
Express API/WebSocket server behind it. nginx proxies `/api` and `/collab` to the backend, so the
whole app is available through one port (3005 by default). The SQLite database, Yjs document state
and uploaded images live in the named `margin-data` volume.

```bash
./setup.sh
```

`setup.sh` always rebuilds both images with `docker compose build --no-cache`. If the services are
already running, it recreates the containers from the fresh images; otherwise it starts them.
Images replaced by the rebuild are removed afterwards, unless a container still references them.
It waits until both `/api/health` and the frontend HTML are reachable before returning, then
prints the service status.

To use a different frontend host port, set `MARGIN_PORT` in `.env` (for example
`MARGIN_PORT=8080`). `COOKIE_SECURE=true` should be set when running behind HTTPS.

```bash
docker compose logs -f frontend  # follow frontend logs
docker compose logs -f margin    # follow API/WebSocket logs
docker compose down              # stop the containers, keep data
docker compose down -v           # stop and delete the data volume
```

## Production without Docker

```bash
npm run build
npm start
```

The Express server serves the built client from `dist/` on port 3005.

## Configuration

Copy `.env.example` to `.env` if you want to change the defaults. The server reads:

| Variable        | Default | Purpose                                             |
| --------------- | ------- | --------------------------------------------------- |
| `PORT`          | `3005`  | API/WebSocket port                                  |
| `HOST`          | `0.0.0.0` | Bind address                                      |
| `DATA_DIR`      | `.data` | SQLite database and Yjs document state              |
| `COOKIE_SECURE` | `false` | Always set the `Secure` cookie flag (use over HTTPS)  |
| `TRUST_PROXY`   | `false` | Trust `X-Forwarded-*` headers from a reverse proxy   |
| `SESSION_SWEEP_MS` | `30000` | How often (ms) live collaboration sockets are re-checked against sessions and document access |

Set `TRUST_PROXY=true` when running behind the included nginx proxy (Docker Compose does this
automatically). Only enable it when the API itself is not directly reachable, so clients cannot
spoof their forwarded address.

## Security

- Session cookies are `HttpOnly` and `SameSite=Lax`; passwords are hashed with scrypt and a
  per-user salt. Set `COOKIE_SECURE=true` behind HTTPS: it forces the `Secure` flag even when a
  proxy in front of the app reports plain HTTP (as the bundled nginx does when TLS ends upstream).
- Only a SHA-256 digest of each session token is stored, so a leaked database or backup cannot be
  replayed as a login. Sessions created by older versions are upgraded in place on first boot.
- Login and registration are rate limited, and unknown usernames are checked against a dummy hash
  so response timing does not confirm whether an account exists. Changing your password or deleting
  your account confirms the current password, and repeated wrong confirmations are rate limited.
- Websocket upgrades are restricted to the same origin, and live collaboration sockets close
  immediately on logout or admin demotion and within 30 seconds of session expiry. The live
  workspace event stream is tied to its session the same way: it closes on logout, password
  reset, or account removal, and re-validates the session on every heartbeat.
- Presence identity is rewritten server-side from the authenticated session, so collaborators
  cannot impersonate another account or inject CSS through presence colors.
- The same-origin check compares the request Origin with the host the request was made to, so a
  proxy has to report the host the browser used. The included nginx forwards `X-Forwarded-Host`
  with the port; `Host` alone drops it, which would make every proxied write look cross-origin.
- Production responses include a Content Security Policy, frame denial, referrer and permissions
  policies. HSTS is sent when the request arrives over HTTPS.
- Image storage is capped per document and per account, profile pictures are capped at one file of
  5 MB per account, and collaboration messages and document state have size limits to keep a single
  account from exhausting server storage. Picture uploads are identified by their magic bytes, not
  the declared content type.
- A folder owner cannot move or re-share a folder that contains documents owned by someone else;
  only an administrator can change its effective access.
- Public links are owner-controlled: the owner can always see and revoke theirs, even after losing
  access to the document, and deleting an account makes its transferred documents private again.

## Tests

```bash
npm run test:api   # API + auth + persistence + search tests (node:test)
npm run test:e2e   # Playwright: two-user editing, rendered markdown, folders, search, layout
```

The end-to-end suite starts the dev servers itself. Install Chromium once with
`npx playwright install chromium` if needed.

## Architecture

```
server/            Express 5 API, SQLite, Yjs WebSocket server, admin API
client/src/
  pages/           Sign in / register
  components/      Sidebar tree, search results, dialogs, empty state, icons
  editor/          CodeMirror + Yjs binding, inline markdown renderer, presence
  hooks/           Workspace tree loading, mutations, workspace search
  styles/          Design tokens and shared primitives
tests/             API and Playwright tests
```

Collaboration uses the standard `y-websocket` v3 protocol. The shared text is a `Y.Text` named
`content`; awareness carries `{ id, username, color }` so `y-codemirror.next` can render named
remote carets. Each document's encoded CRDT state is stored at `DATA_DIR/docs/<id>.bin`, debounced
on edits and flushed when the last editor disconnects. SQLite holds users, sessions, folders, and
document metadata.

Edits made while the socket is closed are buffered in IndexedDB
(`client/src/editor/offlineStorage.js`) as the encoded document state, because a partial update cannot
be applied on its own to an empty document. The buffer serves the reload case: a fresh document on the
next mount applies the record again, and the standard `y-websocket` handshake then carries the restored
content to the server — the server sends a SyncStep1 on every connection and the provider answers with
the diff of everything the server is missing, so no manual send is needed. Yjs merges the buffered
content with anything changed while the tab was away, and the record is dropped once a sync has
completed. Records are also discarded when the signed-in account changes, so one user's undelivered
text is never restored under another's session.

Workspace search answers from an FTS5 index over the title and body text of each document, so a
query reads the index instead of every document, ranks matches by relevance, and takes the shown
snippet from the indexed text. Each search term is quoted as a phrase, so a term that looks like
search syntax is not parsed as an operator. The index is refreshed when a document is created, renamed
or deleted, and on each debounced save; documents written before the index existed are indexed once at
boot. Results are capped at 50, from at most 1000 ranked candidates, and access is checked for every
candidate before it is returned.

## Notes

- The workspace is shared through nested permissions: folders default to parent-folder access, and
  documents default to inheriting their folder. Folder access is managed from the folder actions
  menu; document access from the top-right access control. Owners and administrators retain access.
- There are no default accounts. The first person to register becomes the workspace admin.
- Admins can turn self-signup off from **Admin settings** and create accounts there instead.
- Disabled accounts are signed out and can't sign back in until re-enabled. Deleting an account
  transfers the folders and documents it created to the administrator performing the deletion.
- Accounts created by an administrator start on a temporary password. Their first sign-in opens a
  password-setup screen instead of the workspace, and the server refuses every other endpoint —
  including collaboration sockets — until the password has been replaced with their own.
- Passwords are hashed with scrypt and a per-user salt. Sessions expire after 30 days.
- Uploaded images (PNG, JPEG, GIF and WebP, up to 10 MB) are stored in the data directory under
  `images/`; remote image URLs are never downloaded or stored by the server.
- Markdown renders inside the editor itself. Raw HTML is shown as text, never executed.
