# Margin

A calm, collaborative markdown editor. Shared documents, nested folders, and live cursors that
show exactly who is writing where.

![Two people editing the same document, with Bob's named cursor visible](docs/screenshot-collaboration.png)

## What it does

- **Accounts** — register or sign in with a username and password. Sessions are httpOnly cookies.
- **Workspace admin** — the first account becomes the administrator. Admins can turn self-signup
  on or off, create accounts, change passwords, promote or demote other admins, and disable or
  delete accounts.
- **Shared workspace** — everyone sees the folders and documents they have access to.
- **Folder permissions** — folders can be restricted to specific people. Documents inherit their
  folder’s permissions and can narrow them, but can never include people outside the folder.
- **Folders and documents** — create, rename, move, and delete both from the sidebar; arbitrary
  nesting with cycle protection. Right-click the sidebar to create items in place.
- **Document access** — choose “everyone with folder access” or “only people I choose” and pick the
  people while creating a document, then adjust invitations from the access control in the top
  right.
- **Public sharing** — the owner can publish a read-only `/s/doc/<id>` link that works without an
  account. Only the owner can create or revoke it.
- **Markdown download** — save the current document as a `.md` file from the top bar.
- **Markdown import** — drag `.md` files from your computer onto the sidebar to import them as
  documents; drop one on a folder to file it there.
- **Images** — drop or paste an image to upload it with the document, or insert a remote image
  URL. Uploaded images are cleaned up when their Markdown reference is removed.
- **Realtime editing** — Yjs CRDTs merge concurrent edits without conflicts. Changes are persisted
  server-side and survive reconnects.
- **Live workspace** — folder, document and permission changes appear in every open tab without a
  refresh. Deleted documents close automatically for everyone who has them open.
- **Live presence** — teammate avatars, usernames, colored selections, and a named caret at every
  remote cursor.
- **Rendered markdown** — headings, emphasis, links, lists, tasks, tables, images and code render in
  place. No preview pane; the rendered document is the editor.
- **Light and dark** — warm paper theme in both, follows the system by default with a manual toggle.

### Rendering model

There is one editing surface. Markdown blocks render inline while you write. Inline formatting
markers appear only on the line being edited; block markers (headings, lists, quotes, code fences)
appear only when the caret is at the start of that line. Tables appear as real tables; click one to
edit its Markdown source, then click outside to render it again. No Write/Split/Preview switch.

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

One Compose project, one service named `margin`. The Node server serves the built client, the API
and the WebSocket endpoint itself, so there is no separate front-door service.

```bash
./setup.sh
```

`setup.sh` works from any directory. It checks for Docker, Compose and curl, creates the state
directory, rebuilds the image with `docker compose build --pull --no-cache`, force-recreates the
container, waits up to 60 seconds for the health endpoint, and then prints the URL, data paths and
the log and stop commands. On failure it prints `docker compose ps` and recent logs.

The container runs as the host user's UID/GID so bind-mounted state stays editable, drops all
capabilities, and rotates logs at 10 MB × 3 files.

### Where state lives

Everything is bind-mounted under the repository, and none of it is committed:

| Path | Contents |
| --- | --- |
| `data/` | SQLite database (`margin.db`), Yjs document state under `docs/`, uploaded images under `images/` |

`./setup.sh` creates `data/`. State survives rebuilds, container removal and host reboots. If you
are switching from an older named volume, copy it in once before the first run:

```bash
mkdir -p data
docker run --rm -v margin-data:/old -v "$PWD/data:/new" alpine sh -c 'cp -a /old/. /new/.'
```

### Environment overrides

Copy `.env.example` to `.env`, or export the values in your shell. `setup.sh` supplies the defaults
below, so nothing is required.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MARGIN_PORT` | `3005` | Host port |
| `MARGIN_BIND` | `0.0.0.0` | Host bind address for the published port |
| `MARGIN_UID` / `MARGIN_GID` | host user | User the container runs as, so bind-mounted files stay writable |
| `TZ` | `UTC` | Container timezone |
| `COOKIE_SECURE` | `false` | `Secure` cookie flag; set `true` when serving over HTTPS |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from a reverse proxy |

Health endpoint: `http://127.0.0.1:3005/api/health`.

```bash
docker compose logs -f margin   # follow logs
docker compose down              # stop; state stays in data/
```

### Exposure

The default mapping publishes on `0.0.0.0`, so anything on the network can reach the app, including
the sign-in page. Margin has no reverse proxy in front of it, so set `MARGIN_BIND=127.0.0.1` if the
service should only be reachable from the host, and put a proxy with TLS in front when it should be
reachable from outside.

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
| `COOKIE_SECURE` | `false` | Set the `Secure` cookie flag when serving over HTTPS |
| `TRUST_PROXY`   | `false` | Trust `X-Forwarded-*` headers from a reverse proxy   |

Set `TRUST_PROXY=true` only when the app is reached through a trusted reverse proxy. The included
Compose setup publishes the container directly, so it leaves this off; enabling it lets clients spoof
their forwarded address.

## Security

- Session cookies are `HttpOnly` and `SameSite=Lax`; passwords are hashed with scrypt and a
  per-user salt. Set `COOKIE_SECURE=true` behind HTTPS.
- Login and registration are rate limited, and unknown usernames are checked against a dummy hash
  so response timing does not confirm whether an account exists.
- Websocket upgrades are restricted to the same origin, and live collaboration sockets close
  immediately on logout or admin demotion and within 30 seconds of session expiry.
- Presence identity is rewritten server-side from the authenticated session, so collaborators
  cannot impersonate another account or inject CSS through presence colors.
- Production responses include a Content Security Policy, frame denial, referrer and permissions
  policies. HSTS is sent when the request arrives over HTTPS.
- Image storage is capped per document and per account, and collaboration messages and document
  state have size limits to keep a single account from exhausting server storage.
- A folder owner cannot move or re-share a folder that contains documents owned by someone else;
  only an administrator can change its effective access.

## Tests

```bash
npm run test:api   # API + auth + persistence tests (node:test)
npm run test:e2e   # Playwright: two-user editing, rendered markdown, folders, layout
```

The end-to-end suite starts the dev servers itself. Install Chromium once with
`npx playwright install chromium` if needed.

## Architecture

```
server/            Express 5 API, SQLite, Yjs WebSocket server, admin API
client/src/
  pages/           Sign in / register
  components/      Sidebar tree, dialogs, empty state, icons
  editor/          CodeMirror + Yjs binding, inline markdown renderer, presence
  hooks/           Workspace tree loading and mutations
  styles/          Design tokens and shared primitives
tests/             API and Playwright tests
```

Collaboration uses the standard `y-websocket` v3 protocol. The shared text is a `Y.Text` named
`content`; awareness carries `{ id, username, color }` so `y-codemirror.next` can render named
remote carets. Each document's encoded CRDT state is stored at `DATA_DIR/docs/<id>.bin`, debounced
on edits and flushed when the last editor disconnects. SQLite holds users, sessions, folders, and
document metadata.

## Notes

- The workspace is shared through nested permissions: folders default to parent-folder access, and
  documents default to inheriting their folder. Folder access is managed from the folder actions
  menu; document access from the top-right access control. Owners and administrators retain access.
- There are no default accounts. The first person to register becomes the workspace admin.
- Admins can turn self-signup off from **Admin settings** and create accounts there instead.
- Disabled accounts are signed out and can't sign back in until re-enabled. Deleting an account
  transfers the folders and documents it created to the administrator performing the deletion.
- Passwords are hashed with scrypt and a per-user salt. Sessions expire after 30 days.
- Uploaded images (PNG, JPEG, GIF and WebP, up to 10 MB) are stored in the data directory under
  `images/`; remote image URLs are never downloaded or stored by the server.
- Markdown renders inside the editor itself. Raw HTML is shown as text, never executed.
