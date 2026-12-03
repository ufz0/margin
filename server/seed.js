import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { closeDb, getDb } from "./db.js";
import { hashPassword } from "./passwords.js";
import { deleteDocumentStateFile, writeTextDocumentState } from "./ydoc.js";

const DEMO_PASSWORD = "margin1234";

const WELCOME = `# Welcome to Margin

Margin is a calm place to write together. Every document here is shared with the whole team, and edits merge as you type.

## A few things to try

- Open this document in two windows and type in both. The edits merge.
- Create a folder in the sidebar, then move a document into it.
- Click any line to edit its Markdown source while the rest stays rendered.

> Good writing is clear thinking made visible.

## Your first checklist

- [x] Sign in as Alice
- [ ] Open a second window as Bob
- [ ] Write something worth keeping

When you are ready, delete the sample documents and make the workspace your own.
`;

const FORMATTING = `# Formatting guide

Margin uses GitHub-flavored Markdown. Headings, lists, tasks, quotes, links and code render as you type, and every line stays editable.

## Text

**Bold**, *italic*, ~~strikethrough~~, and \`inline code\` all work.

## Lists

1. Numbered lists
2. Keep ideas in order
3. Mix in **emphasis** when it helps

- Bullets for loose thoughts
- Nested lists work too
  - Like this
- [ ] An open task
- [x] A finished task

## Code

\`\`\`js
export function greet(name) {
  return "Hello, " + name + ".";
}
\`\`\`

## Tables

| Element | How it looks |
| --- | --- |
| Heading | large serif text |
| Bold | heavier weight |
| Link | underlined |

## Quotes and links

> The best way to learn Markdown is to use it.

[CommonMark](https://commonmark.org) has the full reference.
`;

const LAUNCH_NOTES = `# Launch notes

## What shipped

- A shared workspace for every signed-in member
- Nested folders with move controls
- Live cursors and named selections
- Yjs persistence with a short save debounce

## Before launch

1. Run \`npm run test:api\`
2. Build the client with \`npm run build\`
3. Smoke-test two browsers signed in as different people

> Ship when the quiet parts feel finished.

## Open questions

- [x] Do we need per-document permissions?
- [ ] Should the workspace start with a template?
- [ ] Can we make the empty state friendlier?

\`\`\`bash
npm run build && npm start
\`\`\`
`;

const READING_LIST = `# Reading list

Things worth rereading, in no particular order.

## Craft

- *On Writing Well* — William Zinsser
- *Bird by Bird* — Anne Lamott
- *Several Short Sentences About Writing* — Verlyn Klinkenborg

## Tools

- [Yjs documentation](https://docs.yjs.dev)
- [ProseMirror](https://prosemirror.net)
- [CommonMark spec](https://spec.commonmark.org)

> Read widely, then forget the rules and write the sentence you can hear.

## Notes

- [x] Start a shared reading list
- [ ] Add a short review for each book
- [ ] Set aside twenty quiet minutes a day
`;

export async function seedDemoData() {
  const db = getDb();
  const existing = db.prepare("SELECT COUNT(*) AS count FROM users").get();
  if (existing.count > 0) {
    return { seeded: false };
  }

  const [alicePassword, bobPassword] = await Promise.all([
    hashPassword(DEMO_PASSWORD),
    hashPassword(DEMO_PASSWORD),
  ]);

  const now = Date.now();
  const alice = {
    id: randomUUID(),
    username: "alice",
    color: "#b55432",
    createdAt: now - 60_000,
    password: alicePassword,
  };
  const bob = {
    id: randomUUID(),
    username: "bob",
    color: "#4f7a5a",
    createdAt: now - 59_000,
    password: bobPassword,
  };

  const guides = {
    id: randomUUID(),
    name: "Guides",
    parentId: null,
    createdBy: alice.id,
    createdAt: now - 50_000,
  };
  const product = {
    id: randomUUID(),
    name: "Product",
    parentId: null,
    createdBy: bob.id,
    createdAt: now - 49_000,
  };

  const documents = [
    {
      id: randomUUID(),
      title: "Welcome to Margin",
      folderId: null,
      createdBy: alice.id,
      createdAt: now - 40_000,
      updatedAt: now - 30_000,
      content: WELCOME,
    },
    {
      id: randomUUID(),
      title: "Formatting guide",
      folderId: guides.id,
      createdBy: alice.id,
      createdAt: now - 70_000,
      updatedAt: now - 60_000,
      content: FORMATTING,
    },
    {
      id: randomUUID(),
      title: "Launch notes",
      folderId: product.id,
      createdBy: bob.id,
      createdAt: now - 100_000,
      updatedAt: now - 90_000,
      content: LAUNCH_NOTES,
    },
    {
      id: randomUUID(),
      title: "Reading list",
      folderId: null,
      createdBy: bob.id,
      createdAt: now - 130_000,
      updatedAt: now - 120_000,
      content: READING_LIST,
    },
  ];

  try {
    await Promise.all(
      documents.map((document) =>
        writeTextDocumentState(document.id, document.content),
      ),
    );
  } catch (error) {
    await cleanupFiles(documents.map((document) => document.id));
    throw error;
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const insertUser = db.prepare(
      `INSERT INTO users (id, username, username_lower, password_salt, password_hash, color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const user of [alice, bob]) {
      insertUser.run(
        user.id,
        user.username,
        user.username,
        user.password.salt,
        user.password.hash,
        user.color,
        user.createdAt,
      );
    }

    const insertFolder = db.prepare(
      "INSERT INTO folders (id, name, parent_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const folder of [guides, product]) {
      insertFolder.run(
        folder.id,
        folder.name,
        folder.parentId,
        folder.createdBy,
        folder.createdAt,
      );
    }

    const insertDocument = db.prepare(
      `INSERT INTO documents (id, title, folder_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const document of documents) {
      insertDocument.run(
        document.id,
        document.title,
        document.folderId,
        document.createdBy,
        document.createdAt,
        document.updatedAt,
      );
    }

    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already have been rolled back by SQLite.
    }
    await cleanupFiles(documents.map((document) => document.id));
    throw error;
  }

  return {
    seeded: true,
    users: 2,
    folders: 2,
    documents: documents.length,
  };
}

async function cleanupFiles(documentIds) {
  await Promise.all(
    documentIds.map((documentId) =>
      deleteDocumentStateFile(documentId).catch(() => {}),
    ),
  );
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    const result = await seedDemoData();
    if (result.seeded) {
      console.log(
        `Seeded demo workspace: ${result.users} users, ${result.folders} folders, ${result.documents} documents.`,
      );
    } else {
      console.log("Demo data already exists; nothing to seed.");
    }
  } catch (error) {
    console.error(`Could not seed demo data: ${error.message}`);
    process.exitCode = 1;
  } finally {
    closeDb();
  }
}
