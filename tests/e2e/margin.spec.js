import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";
import {
  PASSWORD,
  createDocument,
  createFolder,
  editorContent,
  focusEditorEnd,
  insertEditorText,
  modKey,
  openRowMenu,
  register,
  signIn,
  signOut,
  typeEditorLines,
  uniqueName,
  waitForEditorText,
} from "./helpers.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z2S8AAAAASUVORK5CYII=";
const TINY_GIF_BASE64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

async function dispatchImageFile(page, kind) {
  return page.evaluate(
    ({ base64, eventKind }) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }

      const transfer = new DataTransfer();
      transfer.items.add(
        new File([bytes], `${eventKind}.png`, { type: "image/png" }),
      );
      const target = document.querySelector(".editor-host .cm-content");
      if (!target) return false;

      const event =
        eventKind === "paste"
          ? new ClipboardEvent("paste", {
              clipboardData: transfer,
              bubbles: true,
              cancelable: true,
            })
          : new DragEvent("drop", {
              dataTransfer: transfer,
              bubbles: true,
              cancelable: true,
              clientX: 0,
              clientY: 0,
            });
      return target.dispatchEvent(event);
    },
    { base64: TINY_PNG_BASE64, eventKind: kind },
  );
}

/**
 * Uses the real Chromium drag pipeline (not a synthetic DOM event) and drops
 * the file on the editor's side margin, outside the CodeMirror content box.
 */
async function dragFileOntoEditor(page, filePath) {
  const box = await page.locator(".editor-host .cm-editor").boundingBox();
  if (!box) throw new Error("Editor is not visible");
  const x = Math.round(box.x + 48);
  const y = Math.round(box.y + 280);
  const data = { items: [], files: [filePath], dragOperationsMask: 1 };
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data });
    await session.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data });
    await session.send("Input.dispatchDragEvent", { type: "drop", x, y, data });
  } finally {
    await session.detach();
  }
}

/**
 * Uses the real Chromium drag pipeline (not a synthetic DOM event) and drops a
 * file onto any visible element, such as the sidebar or a folder row.
 */
async function dragFileOnto(page, filePath, target) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Drop target is not visible");
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const data = { items: [], files: [filePath], dragOperationsMask: 1 };
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data });
    await session.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data });
    await session.send("Input.dispatchDragEvent", { type: "drop", x, y, data });
  } finally {
    await session.detach();
  }
}

test.describe("accounts", () => {
  test("registers, persists the session, signs out and back in, and rejects a bad password", async ({
    page,
  }) => {
    const username = uniqueName("e2e_auth_");

    await register(page, username);
    await expect(page.locator(".sidebar-username")).toHaveText(username);
    await expect(page.getByRole("button", { name: `Account menu for ${username}` })).toBeVisible();

    // Session survives a full reload.
    await page.reload();
    await expect(page.locator(".sidebar-username")).toHaveText(username, { timeout: 15_000 });
    await expect(page.locator(".app-shell")).toBeVisible();

    await signOut(page, username);

    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: /incorrect username or password/i })).toBeVisible();

    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.locator(".sidebar-username")).toHaveText(username, { timeout: 15_000 });
  });

  test("manage account window changes username, password and profile picture", async ({
    page,
  }) => {
    const username = uniqueName("e2e_manage_");
    await register(page, username);

    // The menu keeps the account info header and offers one account entry.
    // The info header sits outside the role="menu" element, so anchor on the
    // menu container.
    await page.getByRole("button", { name: `Account menu for ${username}` }).click();
    const menu = page.locator(".sidebar-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator(".sidebar-menu-account-name")).toHaveText(username);
    await expect(menu.getByText(/^Joined /)).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Manage account" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Change username" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Delete account" })).toHaveCount(0);

    await menu.getByRole("menuitem", { name: "Manage account" }).click();
    const dialog = page.getByRole("dialog", { name: "Manage account" });
    await expect(dialog).toBeVisible();

    // A profile picture shows up right away; removing falls back to initials.
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "face.png",
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG_BASE64, "base64"),
    });
    await expect(page.locator(".sidebar-account .avatar.has-picture img")).toBeVisible();
    await expect(
      dialog.locator(".manage-account-picture .avatar.has-picture img"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(page.locator(".sidebar-account .avatar.has-picture img")).toHaveCount(0);

    // Change the username; the workspace follows immediately.
    const renamed = uniqueName("e2e_renamed_");
    await dialog.getByLabel("New username").fill(renamed);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.locator(".sidebar-username")).toHaveText(renamed);

    // Change the password; the window stays open and confirms.
    await dialog.getByLabel("Current password").fill(PASSWORD);
    await dialog.getByLabel("New password", { exact: true }).fill("e2e-changed-pass-1");
    await dialog.getByLabel("Confirm new password").fill("e2e-changed-pass-1");
    await dialog.getByRole("button", { name: "Update password" }).click();
    await expect(dialog.getByText(/Password updated/)).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();

    // The new password works after signing out and back in.
    await signOut(page, renamed);
    await signIn(page, renamed, "e2e-changed-pass-1");
    await expect(page.locator(".sidebar-username")).toHaveText(renamed);

    // The danger zone deletes the account and ends at the sign-in screen.
    await page.getByRole("button", { name: `Account menu for ${renamed}` }).click();
    await page.getByRole("menuitem", { name: "Manage account" }).click();
    const manageDialog = page.getByRole("dialog", { name: "Manage account" });
    await expect(manageDialog).toBeVisible();
    await manageDialog.getByLabel("Your password").fill("e2e-changed-pass-1");
    await manageDialog.getByRole("button", { name: "Delete account" }).click();
    await expect(page.getByRole("tab", { name: "Sign in" })).toBeVisible({ timeout: 10_000 });
  });

  test("shows a sun in light mode and a moon in dark mode", async ({ page }) => {
    await page.goto("/");
    const authToggle = page.locator(".auth-theme-toggle");
    await expect(authToggle).toHaveAttribute("aria-label", "Switch to dark theme");
    await expect(authToggle.locator('svg[data-theme-icon="sun"]')).toBeVisible();

    await authToggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(authToggle).toHaveAttribute("aria-label", "Switch to light theme");
    await expect(authToggle.locator('svg[data-theme-icon="moon"]')).toBeVisible();

    await register(page, uniqueName("e2e_theme_"));
    const workspaceToggle = page.locator(".sidebar-theme-toggle");
    await expect(workspaceToggle.locator('svg[data-theme-icon="moon"]')).toBeVisible();
    await workspaceToggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(workspaceToggle.locator('svg[data-theme-icon="sun"]')).toBeVisible();
  });
});

test.describe("workspace tree", () => {
  test("opens on the welcome screen and resumes from Recently edited", async ({ page }) => {
    const username = uniqueName("e2e_welcome_");
    const title = uniqueName("Welcome resume ");

    await register(page, username);
    await createDocument(page, title);
    await expect(page.locator(".doc-title")).toHaveValue(title);

    // Reopening Margin without a document in the URL lands on the welcome
    // screen instead of jumping back into the last document.
    await page.goto("/");
    await expect(page.locator(".empty-title")).toHaveText(`Welcome back, ${username}`, {
      timeout: 15_000,
    });
    await expect(page.locator(".editor-host")).toHaveCount(0);

    // The Recently edited list is the quick way back in. The workspace is
    // shared across tests, so the row is located by this run's unique title.
    const recentRow = page.locator(".recent-row").filter({ hasText: title });
    await expect(recentRow).toHaveCount(1);
    await recentRow.first().click();
    await expect(page.locator(".doc-title")).toHaveValue(title);

    // The brand is the way home from anywhere: it closes the document and
    // clears it from the address bar.
    await page.locator(".sidebar").getByRole("button", { name: "Margin", exact: true }).click();
    await expect(page.locator(".empty-title")).toHaveText(`Welcome back, ${username}`);
    await expect(page.locator(".editor-host")).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("");

    // Going back reopens the document the brand left behind, and Forward
    // returns to the welcome screen instead of leaving the editor open under
    // a bare address.
    await page.goBack();
    await expect(page.locator(".doc-title")).toHaveValue(title);
    await page.goForward();
    await expect(page.locator(".empty-title")).toHaveText(`Welcome back, ${username}`);
    expect(new URL(page.url()).hash).toBe("");
  });

  test("resizes the sidebar by dragging or keyboard and remembers the width", async ({ page }) => {
    const username = uniqueName("e2e_resize_");
    await register(page, username);

    const sidebar = page.locator(".sidebar");
    const resizer = page.getByRole("separator", { name: "Resize sidebar" });
    await expect(resizer).toBeVisible();
    await expect(resizer).toHaveAttribute("aria-valuenow", "280");
    await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(280);

    const box = await resizer.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 80);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 80);
    await page.mouse.up();
    await expect(resizer).toHaveAttribute("aria-valuenow", "360");
    await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(360);

    await resizer.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(resizer).toHaveAttribute("aria-valuenow", "344");
    await page.keyboard.press("Home");
    await expect(resizer).toHaveAttribute("aria-valuenow", "220");
    await page.keyboard.press("ArrowLeft");
    await expect(resizer).toHaveAttribute("aria-valuenow", "220");
    await page.keyboard.press("End");
    await expect(resizer).toHaveAttribute("aria-valuenow", "480");

    // The chosen width survives a reload.
    await resizer.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(resizer).toHaveAttribute("aria-valuenow", "464");
    await page.reload();
    const reloadedResizer = page.getByRole("separator", { name: "Resize sidebar" });
    await expect(reloadedResizer).toHaveAttribute("aria-valuenow", "464");
    await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(464);

    await reloadedResizer.dblclick();
    await expect(reloadedResizer).toHaveAttribute("aria-valuenow", "280");
    await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(280);
  });

  test("shows a single sidebar toggle that stays visible in the topbar", async ({ page }) => {
    const username = uniqueName("e2e_toggle_");
    const title = uniqueName("Toggle check ");
    await register(page, username);

    const toggles = page.getByRole("button", { name: /^(open|close) sidebar$/i });

    // The welcome screen keeps the one topbar toggle even while the sidebar is open.
    await expect(toggles).toHaveCount(1);
    await expect(toggles.first()).toHaveAttribute("aria-label", "Close sidebar");

    // The same button closes and reopens the sidebar in either state.
    await toggles.first().click();
    await expect(page.locator(".sidebar")).toBeHidden();
    await expect(toggles.first()).toHaveAttribute("aria-label", "Open sidebar");
    await toggles.first().click();
    await expect(page.locator(".sidebar")).toBeVisible();

    // The editor view keeps the single toggle as well.
    await createDocument(page, title);
    await expect(page.locator(".editor-pane")).toBeVisible();
    await expect(toggles).toHaveCount(1);
    await expect(toggles.first()).toHaveAttribute("aria-label", "Close sidebar");
  });

  test("creates a blank document with empty content", async ({ page }) => {
    const username = uniqueName("e2e_blank_");
    await register(page, username);

    const newDocumentButton = page.locator(".sidebar-new-document");
    const idleBackground = await newDocumentButton.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    );
    expect(idleBackground).toBe("rgba(0, 0, 0, 0)");
    await newDocumentButton.hover();
    await page.waitForTimeout(200);
    const hoverBackground = await newDocumentButton.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    );
    expect(hoverBackground).toBe("rgba(217, 119, 87, 0.11)");

    await page.locator(".sidebar").getByRole("button", { name: "New document", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "New document" });
    await dialog.getByRole("button", { name: "Create document" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".doc-title")).toHaveValue("Untitled document");
    await expect(page.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

    const activeRow = page.locator(".tree-row.tree-doc.is-active").first();
    await expect(activeRow.locator(".tree-owner-badge")).toHaveText("You");
    await expect(page.locator(".editor-topbar-right")).not.toContainText("Saved");
    await expect(page.locator(".editor-footer")).not.toContainText("Cursors are live");

    const content = await page.evaluate(() => {
      const clone = document.querySelector(".editor-host .cm-content").cloneNode(true);
      clone.querySelectorAll(".cm-placeholder").forEach((node) => node.remove());
      return clone.textContent;
    });
    expect(content).toBe("");
  });

  test("moves documents by dragging them into folders", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_drag_");
    const folder = uniqueName("Drag folder ");
    const document = uniqueName("Dragged doc ");
    await register(page, username);
    await createFolder(page, folder);
    await createDocument(page, document);

    const folderRow = page
      .locator(".tree-row.tree-folder")
      .filter({ hasText: folder })
      .first();
    const folderId = await folderRow.getAttribute("data-create-folder-id");
    const documentRow = page
      .locator(".tree-row.tree-doc")
      .filter({ hasText: document })
      .first();
    await expect(documentRow.locator(".tree-owner-badge")).toHaveText("You");

    await documentRow.dragTo(folderRow);

    await expect
      .poll(
        async () =>
          page.evaluate(async (title) => {
            const tree = await fetch("/api/tree").then((response) => response.json());
            return tree.documents.find((item) => item.title === title)?.folderId ?? null;
          }, document),
        { timeout: 10_000 },
      )
      .toBe(folderId);
    await expect(
      page.locator(".sidebar .tree-row.tree-doc").filter({ hasText: document }),
    ).toBeVisible();

    const rootTarget = uniqueName("Root target doc ");
    await createDocument(page, rootTarget);
    const rootTargetRow = page
      .locator(".tree-row.tree-doc")
      .filter({ hasText: rootTarget })
      .first();
    const movedRow = page
      .locator(".sidebar .tree-row.tree-doc")
      .filter({ hasText: document })
      .first();
    await movedRow.dragTo(rootTargetRow);
    await expect
      .poll(
        async () =>
          page.evaluate(async (title) => {
            const tree = await fetch("/api/tree").then((response) => response.json());
            return tree.documents.find((item) => item.title === title)?.folderId ?? null;
          }, document),
        { timeout: 10_000 },
      )
      .toBe(null);
  });

  test("moves folders by dragging them into folders and back out to the root", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_folderrag_");
    const alpha = uniqueName("Alpha folder ");
    const beta = uniqueName("Beta folder ");
    const gamma = uniqueName("Gamma folder ");

    await register(page, username);
    await createFolder(page, alpha);
    await createFolder(page, beta);
    await createFolder(page, gamma);

    const folderRow = (name) =>
      page.locator(".tree-row.tree-folder").filter({ hasText: name }).first();
    const parentOf = (name) =>
      page.evaluate(async (title) => {
        const tree = await fetch("/api/tree").then((response) => response.json());
        return tree.folders.find((item) => item.name === title)?.parentId ?? null;
      }, name);

    const alphaId = await folderRow(alpha).getAttribute("data-create-folder-id");
    const betaId = await folderRow(beta).getAttribute("data-create-folder-id");

    await folderRow(gamma).dragTo(folderRow(alpha));
    await expect.poll(() => parentOf(gamma), { timeout: 10_000 }).toBe(alphaId);

    // A folder that has contents moves as a whole subtree.
    await folderRow(alpha).dragTo(folderRow(beta));
    await expect.poll(() => parentOf(alpha), { timeout: 10_000 }).toBe(betaId);
    await expect.poll(() => parentOf(gamma), { timeout: 10_000 }).toBe(alphaId);

    // Moving a folder opens its new parent, so the dragged folder is already
    // visible inside it and can be dragged straight back out.
    await expect(folderRow(alpha)).toBeVisible();
    const nav = page.locator(".sidebar-nav");
    const navBox = await nav.boundingBox();
    await folderRow(alpha).dragTo(nav, {
      targetPosition: { x: Math.round(navBox.width / 2), y: navBox.height - 20 },
    });
    await expect.poll(() => parentOf(alpha), { timeout: 10_000 }).toBe(null);
    await expect.poll(() => parentOf(gamma), { timeout: 10_000 }).toBe(alphaId);
  });

  test("pins documents and folders into a collapsible Pinned section", async ({ page }) => {
    const username = uniqueName("e2e_pin_");
    const title = uniqueName("Pinned doc ");
    const folderName = uniqueName("Pinned folder ");
    const nestedFolder = uniqueName("Nested folder ");
    const nestedDoc = uniqueName("Nested doc ");

    await register(page, username);
    await createDocument(page, title);
    await createFolder(page, folderName);

    await expect(page.locator(".sidebar-pinned")).toHaveCount(0);

    const row = (name) => page.locator(".sidebar .tree-row").filter({ hasText: name }).first();

    const openMenu = async (name) => {
      // The row sits below the fold in a busy workspace; bringing it into view
      // first keeps the More button clear of the sticky sidebar header.
      await row(name).scrollIntoViewIfNeeded();
      await row(name).getByRole("button", { name: `More actions for ${name}` }).click();
      const menu = page.locator(".sidebar-menu");
      await expect(menu).toBeVisible();
      return menu;
    };

    // Something to pin along with the folder, so the section has to show more
    // than the folder row itself.
    const createInside = async (kind, name) => {
      const menu = await openMenu(folderName);
      await menu
        .getByRole("menuitem", {
          name: kind === "folder" ? "New folder here" : "New document here",
        })
        .click();
      const dialog = page.getByRole("dialog", {
        name: kind === "folder" ? "New folder" : "New document",
      });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel(kind === "folder" ? "Name" : "Title").fill(name);
      await dialog
        .getByRole("button", { name: kind === "folder" ? "Create folder" : "Create document" })
        .click();
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      await page.waitForTimeout(300);
    };

    await createInside("folder", nestedFolder);
    await createInside("document", nestedDoc);

    // The icon is part of the contract: pinning has to change it, not just the label.
    const iconMarkup = (item) => item.locator(".menu-icon svg").evaluate((svg) => svg.innerHTML);

    let menu = await openMenu(folderName);
    await menu.getByRole("menuitem", { name: "Pin", exact: true }).click();
    await page.waitForTimeout(400);

    menu = await openMenu(title);
    const pinItem = menu.getByRole("menuitem", { name: "Pin", exact: true });
    await expect(pinItem).toBeVisible();
    const pinIcon = await iconMarkup(pinItem);
    await pinItem.click();

    const pinned = page.locator(".sidebar-pinned");
    await expect(pinned).toBeVisible();
    await expect(pinned.locator(".sidebar-section-title")).toHaveText("Pinned");
    // Folders are listed before documents.
    await expect(pinned.locator(".tree-label")).toContainText([folderName, title]);

    // A pinned folder carries its contents with it, and the row toggles them.
    const pinnedLabels = pinned.locator(".tree-label");
    const pinnedFolder = pinned.locator(".tree-row.tree-folder").first();
    await expect(pinnedFolder).toBeVisible();
    if (
      (await pinnedFolder.locator(".tree-row-main").getAttribute("aria-expanded")) !== "true"
    ) {
      await pinnedFolder.locator(".tree-row-main").click();
    }
    await expect(pinnedLabels).toContainText([folderName, nestedFolder, nestedDoc]);
    await pinnedFolder.locator(".tree-row-main").click();
    await expect(pinnedLabels).toHaveText([folderName, title]);
    await pinnedFolder.locator(".tree-row-main").click();
    await expect(pinnedLabels).toContainText([folderName, nestedFolder, nestedDoc]);

    // The pinned document's own menu now offers Unpin with a different icon.
    menu = await openMenu(title);
    const unpinItem = menu.getByRole("menuitem", { name: "Unpin", exact: true });
    await expect(unpinItem).toBeVisible();
    expect(await iconMarkup(unpinItem)).not.toBe(pinIcon);
    await page.keyboard.press("Escape");

    // The heading collapses the list and brings it back.
    const heading = pinned.getByRole("button", { name: "Pinned", exact: true });
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(pinned.locator(".tree-label")).toHaveCount(0);
    await heading.click();
    await expect(pinnedLabels).toContainText([folderName, nestedFolder, nestedDoc]);

    // Unpinning both empties the section away.
    menu = await openMenu(title);
    await menu.getByRole("menuitem", { name: "Unpin", exact: true }).click();
    await page.waitForTimeout(400);
    menu = await openMenu(folderName);
    await menu.getByRole("menuitem", { name: "Unpin", exact: true }).click();
    await expect(page.locator(".sidebar-pinned")).toHaveCount(0);
  });

  test("right-clicking a pinned document opens its full menu", async ({ page }) => {
    const username = uniqueName("e2e_pinned_menu_");
    const title = uniqueName("Pinned menu doc ");

    await register(page, username);
    await createDocument(page, title);

    // Pin the document from the row menu in the tree.
    const treeRow = page.locator(".sidebar-nav .tree-row").filter({ hasText: title }).first();
    await treeRow.scrollIntoViewIfNeeded();
    await treeRow.getByRole("button", { name: `More actions for ${title}` }).click();
    const rowMenu = page.getByRole("menu");
    await expect(rowMenu).toBeVisible();
    await rowMenu.getByRole("menuitem", { name: "Pin", exact: true }).click();

    const pinned = page.locator(".sidebar-pinned");
    await expect(pinned).toBeVisible();

    // The right-click menu on the pinned row carries the document actions —
    // not just the create buttons the blank-space menu shows.
    const pinnedRow = pinned.locator(".tree-row").filter({ hasText: title }).first();
    await pinnedRow.scrollIntoViewIfNeeded();
    await pinnedRow.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Document actions" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^New / })).toHaveCount(0);

    // Unpinning from the context menu works like it does from the row menu.
    await menu.getByRole("menuitem", { name: "Unpin", exact: true }).click();
    await expect(pinned).toHaveCount(0);
  });

  test("right-clicking a pinned folder opens its full menu and creates inside it", async ({
    page,
  }) => {
    const username = uniqueName("e2e_pinned_folder_");
    const folderName = uniqueName("Pinned menu folder ");
    const title = uniqueName("Pinned folder doc ");

    await register(page, username);
    await createFolder(page, folderName);

    // Pin the folder from the row menu in the tree.
    const treeRow = page.locator(".sidebar-nav .tree-row").filter({ hasText: folderName }).first();
    await treeRow.scrollIntoViewIfNeeded();
    await treeRow
      .getByRole("button", { name: `More actions for ${folderName}` })
      .click();
    const rowMenu = page.getByRole("menu");
    await expect(rowMenu).toBeVisible();
    await rowMenu.getByRole("menuitem", { name: "Pin", exact: true }).click();

    const pinned = page.locator(".sidebar-pinned");
    await expect(pinned).toBeVisible();
    const pinnedFolder = pinned
      .locator(".tree-row.tree-folder")
      .filter({ hasText: folderName })
      .first();
    await pinnedFolder.scrollIntoViewIfNeeded();
    await pinnedFolder.click({ button: "right" });

    // The right-click menu carries the folder actions, including a create
    // entry that targets this folder instead of the root.
    const menu = page.getByRole("menu", { name: "Folder actions" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();

    await menu.getByRole("menuitem", { name: "New document here" }).click();
    const dialog = page.getByRole("dialog", { name: "New document" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Title").fill(title);
    await dialog.getByRole("button", { name: "Create document" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 10_000 });

    // The new document lives inside the pinned folder, not at the root.
    const placement = await page.evaluate(
      async ({ folderName, title }) => {
        const tree = await fetch("/api/tree").then((response) => response.json());
        const folder = tree.folders.find((item) => item.name === folderName) ?? null;
        const created = tree.documents.find((item) => item.title === title) ?? null;
        return {
          folderId: folder ? String(folder.id) : null,
          documentFolderId:
            created && created.folderId != null ? String(created.folderId) : null,
        };
      },
      { folderName, title },
    );
    expect(placement.folderId).not.toBeNull();
    expect(placement.documentFolderId).toBe(placement.folderId);
  });

  test("imports Markdown files dropped on the sidebar", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_import_");
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "margin-import-"));
    const firstPath = path.join(tempDir, "Meeting notes.md");
    const secondPath = path.join(tempDir, "Second notes.md");
    const rejectedPath = path.join(tempDir, "Not markdown.txt");
    await writeFile(firstPath, "# Meeting notes\n\n- Ship the import feature\n- Tell the team\n");
    await writeFile(secondPath, "Second imported document.\n");
    await writeFile(rejectedPath, "plain text\n");

    try {
      await register(page, username);

      // Drop on the sidebar chrome: the file becomes a root document.
      await dragFileOnto(page, firstPath, page.locator(".sidebar-header"));
      await expect(page.locator(".doc-title")).toHaveValue("Meeting notes");
      await waitForEditorText(page, "Ship the import feature");

      const imported = await page.evaluate(async () => {
        const tree = await fetch("/api/tree").then((response) => response.json());
        return tree.documents.find((document) => document.title === "Meeting notes") ?? null;
      });
      expect(imported).not.toBeNull();
      expect(imported.folderId).toBeNull();

      // Dropping another file on a folder row files it inside that folder.
      const folder = uniqueName("Import folder ");
      await createFolder(page, folder);
      const folderRow = page
        .locator(".tree-row.tree-folder")
        .filter({ hasText: folder })
        .first();
      const folderId = await folderRow.getAttribute("data-create-folder-id");
      await dragFileOnto(page, secondPath, folderRow);
      await expect(page.locator(".doc-title")).toHaveValue("Second notes");
      await expect
        .poll(
          async () =>
            page.evaluate(async () => {
              const tree = await fetch("/api/tree").then((response) => response.json());
              return tree.documents.find((document) => document.title === "Second notes")
                ?.folderId ?? null;
            }),
          { timeout: 10_000 },
        )
        .toBe(folderId);

      // Unsupported files are rejected with a visible message.
      await dragFileOnto(page, rejectedPath, page.locator(".sidebar-header"));
      await expect(
        page.locator(".sidebar-import-error").filter({ hasText: "Only Markdown" }),
      ).toBeVisible();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shares a document through a public read-only link and revokes it", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_share_");
    const title = uniqueName("Shared note ");
    const body = "This paragraph is visible through the public link.";

    await register(page, username);
    await createDocument(page, title);
    await typeEditorLines(page, [body]);
    await expect(page.locator(".editor-host .cm-content")).toContainText(body);

    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share document" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Public link is off")).toBeVisible();

    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("Public link is on")).toBeVisible();
    const publicUrl = await dialog.getByLabel("Public link").inputValue();
    expect(publicUrl).toMatch(/\/s\/doc\/[0-9a-f-]+$/);
    const documentId = publicUrl.split("/s/doc/")[1];

    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    try {
      await publicPage.goto(publicUrl);
      await expect(publicPage.locator(".public-page")).toBeVisible();
      await expect(publicPage.locator(".public-doc-title")).toHaveText(title);
      await expect(publicPage.locator(".public-editor .cm-content")).toContainText(body);
      await expect(publicPage.locator(".public-editor .cm-content")).toHaveAttribute(
        "contenteditable",
        "false",
      );
      await expect(
        publicPage.getByRole("button", { name: "Share", exact: true }),
      ).toHaveCount(0);

      // A signed-in non-owner can open the workspace document but cannot share it.
      const guestContext = await browser.newContext();
      const guestPage = await guestContext.newPage();
      try {
        await register(guestPage, uniqueName("e2e_share_guest_"));
        await guestPage.goto(`/#/doc/${documentId}`);
        await expect(guestPage.locator(".doc-title")).toHaveValue(title);
        await expect(
          guestPage.getByRole("button", { name: "Share", exact: true }),
        ).toHaveCount(0);
      } finally {
        await guestContext.close();
      }

      await dialog.getByRole("button", { name: "Stop sharing" }).click();
      await expect(dialog.getByText("Public link is off")).toBeVisible();
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toBeHidden();

      await publicPage.reload();
      await expect(publicPage.locator(".public-error-card")).toBeVisible();
      await expect(publicPage.locator(".public-error-card")).toContainText(
        "This link isn't available",
      );
    } finally {
      await publicContext.close();
    }
  });

  test("creates, renames, moves and deletes folders and documents", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_tree_");
    const folder = uniqueName("Folder ");
    const document = uniqueName("Doc ");
    const renamed = `${document} renamed`;

    await register(page, username);
    await expect(page.locator(".sidebar-tagline")).toHaveCount(0);
    await createFolder(page, folder);
    await createDocument(page, document);

    const ownedFolderRow = page
      .locator(".tree-row.tree-folder")
      .filter({ hasText: folder })
      .first();
    await expect(ownedFolderRow.locator(".tree-owner-badge")).toHaveText("You");

    // Rename the active document from the sidebar menu.
    await openRowMenu(page, document);
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const renameDialog = page.getByRole("dialog", { name: "Rename document" });
    await renameDialog.getByLabel("Title").fill(renamed);
    await renameDialog.getByRole("button", { name: "Save changes" }).click();
    await expect(renameDialog).toBeHidden();
    await expect(page.locator(".doc-title")).toHaveValue(renamed);
    await expect(page.locator(".sidebar").getByText(renamed, { exact: true })).toBeVisible();

    // Move it into the folder; the folder auto-expands.
    await openRowMenu(page, renamed);
    await page.getByRole("menuitem", { name: /Move to/ }).click();
    const moveDialog = page.getByRole("dialog", { name: "Move document" });
    await moveDialog.getByRole("radio", { name: folder }).click();
    await moveDialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(moveDialog).toBeHidden();

    // Reopening the dialog focuses the already-checked destination, and one Tab reaches Cancel.
    await openRowMenu(page, renamed);
    await page.getByRole("menuitem", { name: /Move to/ }).click();
    const moveAgain = page.getByRole("dialog", { name: "Move document" });
    const checkedDestination = moveAgain.getByRole("radio", { name: folder });
    await expect(checkedDestination).toBeChecked();
    await expect(checkedDestination).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(moveAgain.getByRole("button", { name: "Cancel" })).toBeFocused();
    await moveAgain.getByRole("button", { name: "Cancel" }).click();

    const sidebar = page.locator(".sidebar");
    await expect(sidebar.getByText(renamed, { exact: true })).toBeVisible();
    // Collapsing the folder hides its child document, proving the move.
    await sidebar.getByRole("button", { name: folder, exact: true }).click();
    await expect(sidebar.getByText(renamed, { exact: true })).toBeHidden();
    await sidebar.getByRole("button", { name: folder, exact: true }).click();
    await expect(sidebar.getByText(renamed, { exact: true })).toBeVisible();

    // Create a second document inside the folder from its row menu.
    const nested = uniqueName("Inside ");
    await openRowMenu(page, folder);
    await page.getByRole("menuitem", { name: "New document here" }).click();
    const createDialog = page.getByRole("dialog", { name: "New document" });
    await createDialog.getByLabel("Title").fill(nested);
    await createDialog.getByRole("button", { name: "Create document" }).click();
    await expect(createDialog).toBeHidden();
    await expect(page.locator(".doc-title")).toHaveValue(nested);
    await expect(sidebar.getByText(nested, { exact: true })).toBeVisible();

    // Delete the nested document.
    await openRowMenu(page, nested);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const deleteDoc = page.getByRole("dialog", { name: "Delete document" });
    await deleteDoc.getByRole("button", { name: "Delete document" }).click();
    await expect(deleteDoc).toBeHidden();
    await expect(sidebar.getByText(nested, { exact: true })).toBeHidden();

    // Delete the folder, which also removes the moved document.
    await openRowMenu(page, folder);
    await page.getByRole("menuitem", { name: "Delete folder" }).click();
    const deleteFolder = page.getByRole("dialog", { name: "Delete folder" });
    await expect(deleteFolder).toContainText("also deletes its subfolders");
    await deleteFolder.getByRole("button", { name: "Delete folder" }).click();
    await expect(deleteFolder).toBeHidden();
    await expect(sidebar.getByText(folder, { exact: true })).toBeHidden();
    await expect(sidebar.getByText(renamed, { exact: true })).toBeHidden();
  });
});

test.describe("workspace search", () => {
  test("searches the whole workspace, opens a result, and restores the tree", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_search_");
    const title = uniqueName("Budget plan ");
    // Documents left by earlier tests are workspace-visible, so the term has to
    // be unique to this one for the result count to be meaningful.
    const marker = uniqueName("marker");
    await register(page, username);

    await createDocument(page, title);
    await typeEditorLines(page, [`Forecast for the ${marker} pipeline reviewed in November.`]);

    const sidebar = page.locator(".sidebar");
    const searchInput = sidebar.getByLabel("Search all documents");

    // "/" focuses the search field from anywhere outside a text field.
    await sidebar.getByRole("button", { name: "New document", exact: true }).first().focus();
    await page.keyboard.press("/");
    await expect(searchInput).toBeFocused();

    await searchInput.fill(marker);
    const result = sidebar.locator(".search-result").first();
    await expect(result.getByText(title, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(result.locator(".search-result-snippet")).toContainText(marker, {
      timeout: 20_000,
    });
    await expect(result.getByText("Documents", { exact: true })).toBeVisible();
    await expect(sidebar.getByRole("status")).toContainText("1 result");

    await result.getByRole("button").click();
    await expect(page.locator(".doc-title")).toHaveValue(title);

    await searchInput.fill(`${marker} and ${uniqueName("nothing")}`);
    await expect(sidebar.getByText("Nothing matches", { exact: false })).toBeVisible();

    await searchInput.fill("");
    await expect(sidebar.getByRole("heading", { name: "Documents" })).toBeVisible();
    await expect(sidebar.getByText(title, { exact: true })).toBeVisible();
    await expect(sidebar.locator(".search-result")).toHaveCount(0);
  });
});

test.describe("collaboration", () => {
  test("two accounts see each other's edits, names and cursors", async ({ browser }) => {
    test.setTimeout(150_000);
    const aliceName = uniqueName("e2e_alice_");
    const bobName = uniqueName("e2e_bob_");
    const docTitle = uniqueName("Live doc ");
    const firstLine = "Alice wrote this opening line.";
    const secondLine = "Bob replied while Alice was watching.";

    const aliceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bobContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();

    try {
      await register(alice, aliceName);
      await createDocument(alice, docTitle);
      await typeEditorLines(alice, [firstLine]);

      await register(bob, bobName);

      // The live workspace channel makes new documents appear without a reload.
      const bobSidebar = bob.locator(".sidebar");
      const row = bobSidebar.getByText(docTitle, { exact: true });
      await expect(row).toBeVisible({ timeout: 10_000 });
      await row.click();

      await waitForEditorText(bob, firstLine);

      // Bob adds a line; Alice receives it without a reload.
      await focusEditorEnd(bob);
      await bob.keyboard.type(secondLine);
      await waitForEditorText(alice, secondLine);

      // Presence: Alice sees two editors, Bob's avatar, and a named caret.
      await expect(alice.locator(".presence-text")).toHaveText("2 editing", { timeout: 15_000 });
      await expect(alice.locator(`.avatar[title^="${bobName}"]`)).toBeVisible();
      const caret = alice.locator(".cm-ySelectionInfo").filter({ hasText: bobName });
      await expect(caret.first()).toBeVisible({ timeout: 15_000 });
      await expect(alice.locator(".editor-footer")).not.toContainText("Cursors are live");
      await expect(alice.locator(".editor-topbar-right")).not.toContainText("Saved");

      // Rename reaches Bob live through the workspace event stream.
      const renamed = `${docTitle} renamed`;
      await alice.locator(".doc-title").fill(renamed);
      await alice.locator(".doc-title").press("Enter");
      await expect(
        bob.locator(".sidebar").getByText(renamed, { exact: true }),
      ).toBeVisible({ timeout: 10_000 });

      const bobDocumentRow = bob
        .locator(".tree-row.tree-doc")
        .filter({ hasText: renamed })
        .first();
      await expect(bobDocumentRow).toHaveAttribute("draggable", "false");
      await openRowMenu(bob, renamed);
      const bobMenu = bob.getByRole("menu", { name: "Document actions" });
      await expect(bobMenu.getByRole("menuitem", { name: /Move to/ })).toHaveCount(0);
      await bob.keyboard.press("Escape");

      // Reloading keeps the active document and the merged content.
      await alice.reload();
      await expect(alice.locator(".doc-title")).toHaveValue(renamed, { timeout: 15_000 });
      await waitForEditorText(alice, secondLine);
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });

  test("a caret shared with another editor is not dragged onto their new line", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const aliceName = uniqueName("e2e_caret_alice_");
    const bobName = uniqueName("e2e_caret_bob_");
    const docTitle = uniqueName("Caret doc ");
    const line = "alpha beta gamma";

    const aliceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bobContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();

    try {
      await register(alice, aliceName);
      await createDocument(alice, docTitle);
      // Replace the seeded "# title" heading with one plain line.
      await editorContent(alice).click();
      await alice.keyboard.press(`${modKey()}+a`);
      await alice.keyboard.press("Backspace");
      await insertEditorText(alice, line);

      await register(bob, bobName);
      const bobRow = bob.locator(".sidebar").getByText(docTitle, { exact: true });
      await expect(bobRow).toBeVisible({ timeout: 15_000 });
      await bobRow.click();
      await waitForEditorText(bob, line);

      // Both carets to the same spot inside the line.
      for (const page of [alice, bob]) {
        await editorContent(page).click();
        await page.keyboard.press("Home");
        for (let step = 0; step < 7; step += 1) await page.keyboard.press("ArrowRight");
      }

      // Alice sees Bob's caret inside the line before the split.
      await expect(alice.locator(".cm-ySelectionCaret")).toHaveCount(1, { timeout: 15_000 });

      // Bob's editor loses focus, so his caret keeps its last broadcast.
      await bob.locator(".doc-title").click();

      // Alice presses Enter at the shared caret position.
      await alice.bringToFront();
      await alice.keyboard.press("Enter");

      // The line splits on both screens...
      await expect(editorContent(alice).locator(".cm-line")).toHaveCount(2, { timeout: 15_000 });
      await expect(editorContent(bob).locator(".cm-line")).toHaveCount(2, { timeout: 15_000 });

      // ...and Bob's caret stays on the first line. Regression: the awareness
      // caret resolved past the inserted newline and was dragged onto the new
      // line whenever an edit landed exactly at a shared caret position.
      const firstLine = editorContent(alice).locator(".cm-line").first();
      await expect(firstLine.locator(".cm-ySelectionCaret")).toHaveCount(1);
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });

  test("a cursor label next to your own caret fades out of the way", async ({ browser }) => {
    test.setTimeout(120_000);
    const aliceName = uniqueName("e2e_fade_alice_");
    const bobName = uniqueName("e2e_fade_bob_");
    const docTitle = uniqueName("Fade doc ");
    // Bob's caret on the second line puts his label over the start of the
    // first line, right where Alice's caret is.
    const firstLine = "alpha beta gamma delta epsilon";
    const secondLine = "the quick brown fox jumps over the lazy dog and keeps going";

    const aliceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bobContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();

    try {
      await register(alice, aliceName);
      await createDocument(alice, docTitle);
      // Replace the seeded heading with two plain lines.
      await editorContent(alice).click();
      await alice.keyboard.press(`${modKey()}+a`);
      await alice.keyboard.press("Backspace");
      await insertEditorText(alice, `${firstLine}\n${secondLine}`);

      await register(bob, bobName);
      const bobRow = bob.locator(".sidebar").getByText(docTitle, { exact: true });
      await expect(bobRow).toBeVisible({ timeout: 15_000 });
      await bobRow.click();
      await waitForEditorText(bob, firstLine);

      const bobLabel = alice.locator(".cm-ySelectionInfo").filter({ hasText: bobName });

      // Alice parks her caret eight characters into the first line...
      await editorContent(alice).click();
      await alice.keyboard.press(`${modKey()}+Home`);
      for (let step = 0; step < 8; step += 1) await alice.keyboard.press("ArrowRight");

      // ...and Bob seven characters into the second line, right below her.
      await editorContent(bob).click();
      await bob.keyboard.press(`${modKey()}+End`);
      await bob.keyboard.press("Home");
      for (let step = 0; step < 7; step += 1) await bob.keyboard.press("ArrowRight");
      await expect(bobLabel).toBeVisible({ timeout: 15_000 });

      // His label covers the line above his caret and sits next to Alice's,
      // so it fades instead of blocking her text.
      await expect(bobLabel).toHaveClass(/cm-ySelectionInfoFaded/);

      // Alice moves to the end of her line, out of reach of the label, and
      // it comes back.
      await alice.keyboard.press("End");
      await expect(bobLabel).not.toHaveClass(/cm-ySelectionInfoFaded/);
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });

  test("shows profile pictures in the presence stack, not only initials", async ({ browser }) => {
    test.setTimeout(120_000);
    const aliceName = uniqueName("e2e_pic_a_");
    const bobName = uniqueName("e2e_pic_b_");
    const docTitle = uniqueName("Picture doc ");

    const aliceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bobContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();

    try {
      await register(alice, aliceName);

      await alice.getByRole("button", { name: `Account menu for ${aliceName}` }).click();
      const menu = alice.locator(".sidebar-menu");
      await menu.getByRole("menuitem", { name: "Manage account" }).click();
      const manage = alice.getByRole("dialog", { name: "Manage account" });
      await manage.locator('input[type="file"]').setInputFiles({
        name: "face.png",
        mimeType: "image/png",
        buffer: Buffer.from(TINY_PNG_BASE64, "base64"),
      });
      await expect(alice.locator(".sidebar-account .avatar.has-picture img")).toBeVisible();
      await manage.getByRole("button", { name: "Close" }).click();
      await expect(manage).toBeHidden();

      await createDocument(alice, docTitle);
      await register(bob, bobName);
      await bob.locator(".sidebar").getByText(docTitle, { exact: true }).click();

      await expect(alice.locator(".presence-text")).toHaveText("2 editing", { timeout: 15_000 });
      await expect(bob.locator(".presence-text")).toHaveText("2 editing", { timeout: 15_000 });

      // The presence entry carries the picture flag, so an account with one is
      // an image for everyone who has the document open — including itself.
      const avatarFor = (page, name) => page.locator(`.presence .avatar[title^="${name}"]`);
      await expect(avatarFor(alice, aliceName)).toHaveClass(/has-picture/);
      await expect(avatarFor(alice, aliceName).locator("img")).toBeVisible();
      await expect(avatarFor(bob, aliceName).locator("img")).toBeVisible();

      // An account without one keeps the generated initials.
      await expect(avatarFor(bob, bobName)).not.toHaveClass(/has-picture/);
      await expect(avatarFor(bob, bobName).locator("img")).toHaveCount(0);
      await expect(avatarFor(alice, bobName)).not.toHaveClass(/has-picture/);
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });

  test("deleting a document closes it live for other open editors", async ({ browser }) => {
    test.setTimeout(120_000);
    const aliceName = uniqueName("e2e_delete_alice_");
    const bobName = uniqueName("e2e_delete_bob_");
    const docTitle = uniqueName("Delete live ");

    const aliceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bobContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();

    try {
      await register(alice, aliceName);
      await createDocument(alice, docTitle);
      await expect(alice.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

      await register(bob, bobName);
      const bobRow = bob.locator(".sidebar").getByText(docTitle, { exact: true });
      await expect(bobRow).toBeVisible({ timeout: 10_000 });
      await bobRow.click();
      await expect(bob.locator(".doc-title")).toHaveValue(docTitle, { timeout: 15_000 });

      await openRowMenu(alice, docTitle);
      await alice.getByRole("menuitem", { name: "Delete", exact: true }).click();
      const deleteDialog = alice.getByRole("dialog", { name: "Delete document" });
      await deleteDialog.getByRole("button", { name: "Delete document" }).click();
      await expect(deleteDialog).toBeHidden();

      await expect(bob.locator(".editor-pane")).toHaveCount(0, { timeout: 10_000 });
      await expect(bob.locator(".empty-state")).toBeVisible();
      await expect(bob.locator(".sidebar").getByText(docTitle, { exact: true })).toHaveCount(0);
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });
});

test.describe("offline editing", () => {
  // A page cannot reload while it is offline, so the stored record is read directly:
  // it is what the editor restores on the next mount.
  async function offlineBuffer(page, documentId) {
    return page.evaluate(async (id) => {
      const db = await new Promise((resolve, reject) => {
        const opening = indexedDB.open("margin-offline", 1);
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(new Error("offline storage is not available"));
      });
      const record = await new Promise((resolve) => {
        const request = db.transaction("documents", "readonly").objectStore("documents").get(id);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => resolve(null);
      });
      if (!record) return null;
      // The record holds the encoded document; text inside it is plain bytes.
      const bytes = new Uint8Array(record.state ?? []);
      return { bytes: bytes.length, text: String.fromCharCode(...bytes) };
    }, documentId);
  }

  function documentIdFromPage(page) {
    return /doc\/([0-9a-f-]+)/.exec(new URL(page.url()).hash)?.[1] ?? null;
  }

  test("keeps edits typed offline in the browser and sends them when the connection returns", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const username = uniqueName("e2e_offline_");
    const title = uniqueName("Offline buffer ");
    const typedOffline = uniqueName("typedoffline");

    await register(page, username);
    await createDocument(page, title);
    await typeEditorLines(page, ["typed while online"]);
    await expect(page.locator(".conn-status")).toHaveCount(0);

    await page.context().setOffline(true);
    const status = page.locator(".conn-status");
    await expect(status).toContainText("Offline", { timeout: 30_000 });
    await expect(status).toHaveAttribute("aria-label", /stored on this device/);

    await typeEditorLines(page, [typedOffline]);

    // Nothing can reach the server while offline, so the text is only in the browser.
    // The record is written after a short debounce, so poll for it.
    const documentId = documentIdFromPage(page);
    await expect
      .poll(async () => (await offlineBuffer(page, documentId))?.text ?? "")
      .toContain(typedOffline);

    await page.context().setOffline(false);
    await expect(page.locator(".conn-status")).toHaveCount(0, { timeout: 30_000 });

    // The buffer is dropped once it has been delivered, and the server then indexes the
    // text like any other save — it could only have come from the offline session.
    await expect.poll(async () => (await offlineBuffer(page, documentId)) === null).toBe(true);
    await expect
      .poll(
        async () => {
          const results = await page.evaluate(async (searchTerm) => {
            const response = await fetch(`/api/search?q=${encodeURIComponent(searchTerm)}`);
            return response.json();
          }, typedOffline);
          return results.results?.some((result) => result.snippet.includes(typedOffline)) ?? false;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  // Hash navigation is a route the app itself listens for (the browser back/forward
  // path), so it works while offline and unmounts the editor like a sidebar click.
  function openByHash(page, documentId) {
    return page.evaluate((id) => {
      window.location.hash = `#/doc/${id}`;
    }, documentId);
  }

  test("restores a buffered edit after leaving the document and coming back", async ({ page }) => {
    test.setTimeout(120_000);
    const username = uniqueName("e2e_restore_");
    const title = uniqueName("Restore buffer ");
    const otherTitle = uniqueName("Other document ");
    const typedOffline = uniqueName("restoreoffline");

    await register(page, username);
    await createDocument(page, title);
    const documentId = documentIdFromPage(page);
    await createDocument(page, otherTitle);
    const otherId = documentIdFromPage(page);
    await openByHash(page, documentId);
    await expect(page.locator(".doc-title")).toHaveValue(title);

    await typeEditorLines(page, ["typed while online"]);
    await expect(page.locator(".conn-status")).toHaveCount(0);

    await page.context().setOffline(true);
    await expect(page.locator(".conn-status")).toContainText("Offline", { timeout: 30_000 });
    await typeEditorLines(page, [typedOffline]);
    await expect
      .poll(async () => (await offlineBuffer(page, documentId))?.text ?? "")
      .toContain(typedOffline);

    // Leaving the document unmounts the editor; the undelivered edit has to stay in
    // the browser. Go back online only after the editor is gone, so the record is
    // still undelivered when the document mounts again.
    await openByHash(page, otherId);
    await expect(page.locator(".doc-title")).toHaveValue(otherTitle);
    await page.context().setOffline(false);

    // The fresh mount restores the record, and the sync carries it to the server.
    await openByHash(page, documentId);
    await expect(page.locator(".doc-title")).toHaveValue(title);
    await waitForEditorText(page, typedOffline);
    await expect(page.locator(".conn-status")).toHaveCount(0, { timeout: 30_000 });

    await expect.poll(async () => (await offlineBuffer(page, documentId)) === null).toBe(true);
    await expect
      .poll(
        async () => {
          const results = await page.evaluate(async (searchTerm) => {
            const response = await fetch(`/api/search?q=${encodeURIComponent(searchTerm)}`);
            return response.json();
          }, typedOffline);
          return results.results?.some((result) => result.snippet.includes(typedOffline)) ?? false;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  // The browser's `online` event is the fast path back to the server, but it can be
  // missed — after sleep/wake or an interface change the page can stay disconnected
  // with no follow-up signal at all. A synthetic `offline` event reproduces that
  // disconnect without ever dispatching `online`: the exact state that used to
  // strand the tab on "Offline" until a manual reload.
  test("reconnects when the connection drops and the browser never signals coming back online", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const username = uniqueName("e2e_recover_");
    const title = uniqueName("Recovery ");
    const typedAfter = uniqueName("afterrecover");

    await register(page, username);
    await createDocument(page, title);
    await typeEditorLines(page, ["online first"]);
    await expect(page.locator(".conn-status")).toHaveCount(0);

    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator(".conn-status")).toContainText("Offline", { timeout: 30_000 });

    // No `online` event is dispatched; the app's own recovery has to bring the
    // connection back while navigator.onLine is still true.
    await expect(page.locator(".conn-status")).toHaveCount(0, { timeout: 30_000 });

    // Edits reach the server again once the connection is back.
    await typeEditorLines(page, [typedAfter]);
    await expect
      .poll(
        async () => {
          const results = await page.evaluate(async (searchTerm) => {
            const response = await fetch(`/api/search?q=${encodeURIComponent(searchTerm)}`);
            return response.json();
          }, typedAfter);
          return results.results?.some((result) => result.snippet.includes(typedAfter)) ?? false;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  test("discards the offline buffer when the account signs out", async ({ page }) => {
    test.setTimeout(120_000);
    const username = uniqueName("e2e_signout_");
    const title = uniqueName("Signout buffer ");
    const typedOffline = uniqueName("signoutoffline");

    await register(page, username);
    await createDocument(page, title);
    const documentId = documentIdFromPage(page);
    await typeEditorLines(page, ["typed while online"]);
    await expect(page.locator(".conn-status")).toHaveCount(0);

    await page.context().setOffline(true);
    await expect(page.locator(".conn-status")).toContainText("Offline", { timeout: 30_000 });
    await typeEditorLines(page, [typedOffline]);
    await expect
      .poll(async () => (await offlineBuffer(page, documentId))?.text ?? "")
      .toContain(typedOffline);

    // Signing out works offline — the session is discarded locally either way — and
    // the undelivered buffer must not survive for the next account.
    await signOut(page, username);
    await expect.poll(async () => (await offlineBuffer(page, documentId)) === null).toBe(true);
  });
});

test.describe("markdown editor", () => {
  test("renders Markdown in place and keeps it editable", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_md_");
    const title = uniqueName("Formatting ");

    await register(page, username);
    await createDocument(page, title);
    await insertEditorText(
      page,
      [
        "",
        "## Details",
        "",
        "A paragraph with **bold**, *italic*, `code`, a [link](https://commonmark.org), and a bare address https://example.com/bare.",
        "",
        "- First bullet",
        "- [x] Finished task",
        "- [ ] Open task",
        "",
        "```js",
        "const answer = 42;",
        "```",
        "",
        "| Name | Value |",
        "| --- | --- |",
        "| Rows | 2 |",
        "",
        "The end.",
      ].join("\n"),
    );

    // There is no separate source/preview mode any more.
    await expect(page.locator(".view-switch")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /view$/ })).toHaveCount(0);

    // Blur the editor: a rendered document hides all but the active line's markers.
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(400);

    const heading = page.locator(".cm-md-h1").filter({ hasText: title });
    await expect(heading).toBeVisible();
    await expect(heading).not.toContainText("#");
    const subheading = page.locator(".cm-md-h2").filter({ hasText: "Details" });
    await expect(subheading).toBeVisible();
    await expect(subheading).not.toContainText("##");

    const paragraph = page.locator(".cm-line").filter({ hasText: "A paragraph with bold" });
    await expect(paragraph).toContainText("A paragraph with bold");
    await expect(paragraph).not.toContainText("**");
    // A bare address autolinks like GFM does, while the link's own
    // destination stays hidden behind its label.
    await expect(paragraph).toContainText("https://example.com/bare");
    await expect(paragraph).not.toContainText("commonmark.org");
    await expect(paragraph.locator(".cm-md-inline-code")).toHaveText("code");
    await expect(
      paragraph.locator(".cm-md-link").filter({ hasText: "link" }),
    ).toHaveText("link");
    await expect(
      paragraph.locator(".cm-md-link").filter({ hasText: "example.com/bare" }),
    ).toHaveText("https://example.com/bare");

    await expect(page.locator(".cm-md-bullet")).toHaveCount(1);
    const boxes = page.locator(".cm-md-task-box");
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).toBeChecked();
    await expect(boxes.nth(1)).not.toBeChecked();

    // Clicking a checkbox edits the markdown underneath.
    await boxes.nth(1).click();
    await expect(page.locator(".cm-md-task-box").nth(1)).toBeChecked();

    await expect(page.locator(".cm-md-codeblock")).toHaveCount(3);
    await expect(page.locator(".cm-md-codeblock").filter({ hasText: "const answer = 42;" })).toBeVisible();
    await expect(page.locator(".cm-md-code-info")).toHaveText("js");

    // Tables render as a table until you click them, then the source is editable.
    const tableWidget = page.locator(".cm-md-table-widget");
    await expect(tableWidget).toContainText("Name");
    await expect(tableWidget).toContainText("Rows");
    await expect(tableWidget).toContainText("2");
    await tableWidget.click();
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(0);
    await expect(page.locator(".editor-host .cm-content")).toContainText("| Name | Value |");
    await page.locator(".cm-md-h2").click();
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);

    // Block markers stay hidden while editing. The line start reveals them so
    // heading levels and list markers remain editable.
    const activeHeading = page.locator(".cm-md-h2").filter({ hasText: "Details" });
    await activeHeading.click();
    await expect(activeHeading).not.toContainText("##");
    await page.keyboard.press("Home");
    await expect(activeHeading.locator(".cm-md-mark").first()).toBeVisible();
    await expect(activeHeading).toContainText("##");
    await page.keyboard.press("End");
    await page.keyboard.type(" updated");
    await expect(activeHeading).toContainText("Details updated");
    await expect(activeHeading).not.toContainText("##");
    await page.locator(".cm-line").filter({ hasText: "The end." }).click();
    await expect(activeHeading).toContainText("Details updated");
    await expect(activeHeading).not.toContainText("##");

    // Dark mode and contrast still work in the rendered editor.
    await page.locator(".sidebar").getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    const darkContrast = await page.evaluate(() => {
      const luminance = (rgb) => {
        const channels = rgb
          .match(/[\d.]+/g)
          .slice(0, 3)
          .map((value) => {
            const channel = Number(value) / 255;
            return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      };
      const ratio = (a, b) => {
        const first = luminance(a);
        const second = luminance(b);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      };
      const link = document.querySelector(".cm-md-link");
      const background = getComputedStyle(document.body).backgroundColor;
      return {
        contrast: ratio(getComputedStyle(link).color, background),
        syntaxLink: getComputedStyle(document.documentElement)
          .getPropertyValue("--syntax-link")
          .trim(),
      };
    });
    expect(darkContrast.syntaxLink).toBe("#e0a378");
    expect(darkContrast.contrast).toBeGreaterThanOrEqual(4.5);

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark", { timeout: 15_000 });
    await expect(page.locator(".doc-title")).toHaveValue(title, { timeout: 15_000 });
    await expect(page.locator(".cm-md-h1").filter({ hasText: title })).not.toContainText("#");
  });
});

test.describe("selection formatting", () => {
  test("opens links and formats selected text from the floating bubble", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_format_");
    const title = uniqueName("Format bubble ");

    await register(page, username);
    await createDocument(page, title);
    await insertEditorText(
      page,
      [
        "",
        "Visit [the docs](https://example.com) for details.",
        "",
        "A bare address https://bare.example.com opens too.",
        "",
        "A www address www.scheme.example.org gets its scheme.",
        "",
        "A line above so the bubble has room.",
        "",
        "Plain text to style.",
      ].join("\n"),
    );

    // Links in rendered markdown open in a new tab.
    await page.evaluate(() => {
      window.__openedLinks = [];
      window.open = (url) => {
        window.__openedLinks.push(url);
        return null;
      };
    });
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(400);

    const link = page.locator(".cm-md-link").filter({ hasText: "the docs" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("title", /Open https:\/\/example\.com/);
    await link.click();
    await expect
      .poll(() => page.evaluate(() => window.__openedLinks))
      .toEqual(["https://example.com/"]);
    await expect(page.locator(".editor-host .cm-editor")).not.toHaveClass(/cm-focused/);
    await expect(link).toHaveClass(/cm-md-link/);

    // A bare URL is a GFM autolink: it opens on its own, and a `www.` address
    // opens with the scheme GitHub prepends.
    const bare = page
      .locator(".cm-md-link")
      .filter({ hasText: "https://bare.example.com" });
    await expect(bare).toBeVisible();
    await expect(bare).toHaveAttribute("title", /Open https:\/\/bare\.example\.com/);
    await bare.click();

    const www = page
      .locator(".cm-md-link")
      .filter({ hasText: "www.scheme.example.org" });
    await expect(www).toBeVisible();
    await expect(www).toHaveAttribute("title", /Open www\.scheme\.example\.org/);
    await www.click();

    await expect
      .poll(() => page.evaluate(() => window.__openedLinks))
      .toEqual([
        "https://example.com/",
        "https://bare.example.com/",
        "http://www.scheme.example.org/",
      ]);

    // Double-clicking a word selects it and shows the bubble.
    const line = page
      .locator(".cm-line")
      .filter({ hasText: "text to style" })
      .first();
    const wordPoint = await line.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const index = node.textContent.indexOf("Plain");
        if (index >= 0) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + "Plain".length);
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        node = walker.nextNode();
      }
      return null;
    });
    expect(wordPoint).not.toBeNull();
    await page.mouse.dblclick(wordPoint.x, wordPoint.y);

    const toolbar = page.getByRole("toolbar", { name: "Text formatting" });
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toHaveClass(/is-above/);

    for (const [label, marker] of [
      ["Bold", "**Plain**"],
      ["Italic", "*Plain*"],
      ["Strikethrough", "~~Plain~~"],
      ["Inline code", "`Plain`"],
    ]) {
      await toolbar.getByRole("button", { name: label }).click();
      await expect(line).toContainText(marker);
      await toolbar.getByRole("button", { name: label }).click();
      await expect(line).not.toContainText(marker);
    }

    // The link button wraps the selection and pre-fills on a second click.
    await toolbar.getByRole("button", { name: "Add link" }).click();
    const urlInput = toolbar.getByLabel("Link URL");
    await expect(urlInput).toBeFocused();
    await urlInput.fill("example.com");
    await urlInput.press("Enter");
    await expect(line).toContainText("[Plain](https://example.com)");

    await toolbar.getByRole("button", { name: "Edit link" }).click();
    await expect(toolbar.getByLabel("Link URL")).toHaveValue("https://example.com");
    await toolbar.getByLabel("Link URL").press("Escape");
    await expect(toolbar.getByLabel("Link URL")).toHaveCount(0);
  });
});

test.describe("images", () => {
  test("inserts remote links and uploads pasted or dropped image files", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_images_");
    const title = uniqueName("Images ");

    await register(page, username);
    await createDocument(page, title);
    await expect(page.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

    await insertEditorText(page, "![Remote photo](https://example.com/photo.jpg)");

    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(300);
    const renderedImages = page.locator(".cm-md-image");
    await expect(renderedImages).toHaveCount(1);
    await expect(renderedImages.first()).toHaveAttribute("alt", "Remote photo");
    await expect(renderedImages.first()).toHaveAttribute(
      "src",
      "https://example.com/photo.jpg",
    );

    const uploadResponse = (kind) =>
      page.waitForResponse((response) => {
        const pathname = new URL(response.url()).pathname;
        return (
          response.request().method() === "POST" &&
          /\/api\/documents\/[^/]+\/images$/u.test(pathname)
        );
      });

    const pasteUpload = uploadResponse();
    await focusEditorEnd(page);
    await dispatchImageFile(page, "paste");
    await pasteUpload;
    await page.waitForTimeout(250);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(300);
    await expect(renderedImages).toHaveCount(2, { timeout: 15_000 });

    const gifPath = path.join(
      os.tmpdir(),
      `margin-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.gif`,
    );
    await writeFile(gifPath, Buffer.from(TINY_GIF_BASE64, "base64"));

    try {
      const dropUpload = uploadResponse();
      await focusEditorEnd(page);
      await dragFileOntoEditor(page, gifPath);
      await dropUpload;
      await page.waitForTimeout(250);
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForTimeout(300);
      await expect(renderedImages).toHaveCount(3, { timeout: 15_000 });

      const sources = await renderedImages.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("src")),
      );
      const uploaded = sources.filter((source) =>
        source?.startsWith("/api/documents/"),
      );
      expect(uploaded).toHaveLength(2);
      expect(uploaded.some((source) => source.endsWith(".png"))).toBe(true);
      expect(uploaded.some((source) => source.endsWith(".gif"))).toBe(true);

      const images = await Promise.all(
        uploaded.map((source) =>
          page.evaluate(async (url) => {
            const response = await fetch(url);
            return {
              status: response.status,
              type: response.headers.get("content-type") || "",
              size: (await response.arrayBuffer()).byteLength,
            };
          }, source),
        ),
      );
      expect(images.every((image) => image.status === 200)).toBe(true);
      expect(images.map((image) => image.type)).toEqual(
        expect.arrayContaining(["image/png", "image/gif"]),
      );
      expect(images.every((image) => image.size > 0)).toBe(true);
    } finally {
      await rm(gifPath, { force: true });
    }
  });

  test("keeps rendering an image while the cursor is on its line", async ({ page }) => {
    test.setTimeout(60_000);
    const username = uniqueName("e2e_image_cursor_");
    const title = uniqueName("Image stays ");

    await register(page, username);
    await createDocument(page, title);
    await expect(page.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

    const renderedImages = page.locator(".cm-md-image");
    const content = editorContent(page);

    // The bold markers are the canary: they only appear while the caret is on
    // that line, which proves the caret reached the image on it too.
    await insertEditorText(
      page,
      [
        "",
        "Canary **bold** before ![Remote photo](https://example.com/photo.jpg)",
        "Below the picture.",
      ].join("\n"),
    );
    await expect(renderedImages).toHaveCount(1);
    await expect(content).toContainText("Below the picture.");

    // Walk the caret up onto the image's line with the keyboard.
    await page.keyboard.press("ArrowUp");
    await expect(content).toContainText("**bold**");
    await expect(renderedImages).toHaveCount(1);
    await expect(content).not.toContainText("![Remote photo]");
    await expect(content).not.toContainText("photo.jpg");

    // The line stays writable around the picture: text typed at its end lands
    // after the image, and the picture is still a picture.
    await page.keyboard.press("End");
    await page.keyboard.type(" tail");
    await expect(content).toContainText("tail");
    await expect(renderedImages).toHaveCount(1);
  });

  test("clicking an image selects its markdown and Backspace removes the whole node", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const username = uniqueName("e2e_image_click_");
    const title = uniqueName("Image click ");

    await register(page, username);
    await createDocument(page, title);
    await expect(page.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

    const renderedImages = page.locator(".cm-md-image");
    const content = editorContent(page);

    await insertEditorText(page, "\n![Remote photo](https://example.com/photo.jpg)\n");
    await expect(renderedImages).toHaveCount(1);

    // Clicking selects the image's markdown instead of swapping in the source.
    await renderedImages.first().click();
    await expect(renderedImages).toHaveCount(1);
    await expect(content).not.toContainText("![Remote photo]");
    await expect(content).not.toContainText("photo.jpg");

    // One Backspace takes the whole ![alt](url) with it.
    await page.keyboard.press("Backspace");
    await expect(renderedImages).toHaveCount(0);
    await expect(content).not.toContainText("photo.jpg");
    await expect(content).not.toContainText("!");
  });

  test("typing over a clicked image replaces its markdown", async ({ page }) => {
    test.setTimeout(60_000);
    const username = uniqueName("e2e_image_type_");
    const title = uniqueName("Image typing ");

    await register(page, username);
    await createDocument(page, title);
    await expect(page.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

    const renderedImages = page.locator(".cm-md-image");
    const content = editorContent(page);

    await insertEditorText(page, "\n![Remote photo](https://example.com/photo.jpg)\n");
    await expect(renderedImages).toHaveCount(1);

    await renderedImages.first().click();
    await expect(renderedImages).toHaveCount(1);

    await page.keyboard.type("replaced");
    await expect(renderedImages).toHaveCount(0);
    await expect(content).toContainText("replaced");
    await expect(content).not.toContainText("photo.jpg");
  });
});

test.describe("document tools", () => {
  test("downloads markdown and creates items from the sidebar context menu", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_tools_");
    const title = uniqueName("Download me ");
    await register(page, username);
    await createDocument(page, title);
    await insertEditorText(page, "\nThis is the download body.\n");
    await waitForEditorText(page, "This is the download body.");

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download Markdown" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`${title}.md`);
    const markdown = await readFile(await download.path(), "utf8");
    expect(markdown).toContain(`# ${title}`);
    expect(markdown).toContain("This is the download body.");

    // Right-clicking a file shows document actions only, including access.
    const documentRow = page
      .locator(".sidebar .tree-row.tree-doc")
      .filter({ hasText: title })
      .first();
    await documentRow.click({ button: "right" });
    const documentMenu = page.getByRole("menu", { name: "Document actions" });
    await expect(documentMenu).toBeVisible();
    await expect(documentMenu.getByRole("menuitem", { name: /Access/ })).toBeVisible();
    await expect(documentMenu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(documentMenu.getByRole("menuitem", { name: /Move to/ })).toBeVisible();
    await expect(documentMenu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(documentMenu.getByRole("menuitem", { name: "New document" })).toHaveCount(0);
    await expect(documentMenu.getByRole("menuitem", { name: "New folder" })).toHaveCount(0);

    await documentMenu.getByRole("menuitem", { name: /Access/ }).click();
    const documentAccess = page.getByRole("dialog", { name: "Document access" });
    await expect(documentAccess).toBeVisible();
    await documentAccess.getByRole("button", { name: "Cancel" }).click();
    await expect(documentAccess).toBeHidden();

    const folder = uniqueName("Context folder ");
    await page.locator(".sidebar-section-head").click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Create" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "New document" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "New folder" }).click();

    const folderDialog = page.getByRole("dialog", { name: "New folder" });
    await folderDialog.getByLabel("Name").fill(folder);
    await folderDialog.getByRole("button", { name: "Create folder" }).click();
    await expect(page.locator(".sidebar").getByText(folder, { exact: true })).toBeVisible();

    await page.locator(".sidebar").getByText(folder, { exact: true }).click({ button: "right" });
    const folderMenu = page.getByRole("menu", { name: "Folder actions" });
    await expect(folderMenu).toBeVisible();
    await expect(folderMenu.getByRole("menuitem", { name: "New folder here" })).toBeVisible();
    await folderMenu.getByRole("menuitem", { name: "New document here" }).click();

    const documentTitle = uniqueName("Inside context ");
    const documentDialog = page.getByRole("dialog", { name: "New document" });
    await expect(documentDialog).toContainText(folder);
    await documentDialog.getByLabel("Title").fill(documentTitle);
    await documentDialog.getByRole("button", { name: "Create document" }).click();
    await expect(page.locator(".doc-title")).toHaveValue(documentTitle);
    await expect(
      page.locator(".sidebar").getByText(documentTitle, { exact: true }),
    ).toBeVisible();
  });

  test("creates invite-only documents with people selected and manages them from the top right", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const ownerName = uniqueName("e2e_owner_");
    const guestName = uniqueName("e2e_guest_");
    const title = uniqueName("Private note ");

    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const owner = await ownerContext.newPage();
    const guest = await guestContext.newPage();

    try {
      await register(owner, ownerName);
      await register(guest, guestName);

      await owner
        .locator(".sidebar")
        .getByRole("button", { name: "New document", exact: true })
        .first()
        .click();
      const createDialog = owner.getByRole("dialog", { name: "New document" });
      await createDialog.getByLabel("Title").fill(title);
      await createDialog.getByRole("radio", { name: /Only people I choose/ }).check();

      const inviteGuest = createDialog.getByRole("checkbox", {
        name: `Invite ${guestName}`,
      });
      await expect(inviteGuest).toBeVisible({ timeout: 15_000 });
      await inviteGuest.check();
      await createDialog.getByRole("button", { name: "Create document" }).click();
      await expect(owner.locator(".doc-title")).toHaveValue(title);
      await expect(owner.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

      const ownerRow = owner
        .locator(".sidebar .tree-row.tree-doc")
        .filter({ hasText: title })
        .first();
      await expect(ownerRow.locator(".tree-owner-badge")).toHaveText("You");
      await expect(ownerRow.locator(".tree-lock")).toBeVisible();
      await expect(ownerRow.locator(".tree-owner-badge + .tree-lock")).toHaveCount(1);
      await expect(ownerRow.locator(".tree-lock")).not.toHaveClass(/is-sole-access/);

      // The guest is already signed in; the document appears without a reload.
      const row = guest.locator(".sidebar").getByText(title, { exact: true });
      await expect(row).toBeVisible({ timeout: 10_000 });
      await row.click();
      await expect(guest.locator(".doc-title")).toHaveValue(title, { timeout: 15_000 });
      await expect(
        guest.getByRole("button", { name: "Access", exact: true }),
      ).toHaveCount(0);
      await expect(guest.getByRole("button", { name: "Download Markdown" })).toBeVisible();

      await owner.getByRole("button", { name: "Access", exact: true }).click();
      const accessDialog = owner.getByRole("dialog", { name: "Document access" });
      await expect(accessDialog).toBeVisible();
      await expect(
        accessDialog.getByRole("radio", { name: /Only people with access/ }),
      ).toBeChecked();
      await expect(accessDialog.getByText("Invite people")).toBeVisible();
      await expect(
        accessDialog.getByRole("checkbox", { name: `Allow ${guestName}` }),
      ).toBeChecked();
      await accessDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(accessDialog).toBeHidden();
    } finally {
      await ownerContext.close();
      await guestContext.close();
    }
  });

  test("shows a red lock when the signed-in account is the only one with access", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const ownerName = uniqueName("e2e_sole_owner_");
    const guestName = uniqueName("e2e_sole_guest_");
    const title = uniqueName("Sole note ");
    const folderName = uniqueName("Sole folder ");

    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const owner = await ownerContext.newPage();
    const guest = await guestContext.newPage();

    try {
      await register(owner, ownerName);
      await register(guest, guestName);

      await owner
        .locator(".sidebar")
        .getByRole("button", { name: "New document", exact: true })
        .first()
        .click();
      const createDialog = owner.getByRole("dialog", { name: "New document" });
      await createDialog.getByLabel("Title").fill(title);
      await createDialog.getByRole("radio", { name: /Only people I choose/ }).check();
      await expect(
        createDialog.getByRole("checkbox", { name: `Invite ${guestName}` }),
      ).toBeVisible({ timeout: 15_000 });
      await createDialog.getByRole("button", { name: "Create document" }).click();
      await expect(owner.locator(".doc-title")).toHaveValue(title);
      await expect(owner.locator(".editor-skeleton")).toBeHidden({ timeout: 8000 });

      const documentRow = owner
        .locator(".sidebar .tree-row.tree-doc")
        .filter({ hasText: title })
        .first();
      const documentLock = documentRow.locator(".tree-lock");
      await expect(documentLock).toHaveClass(/is-sole-access/);
      await expect(documentLock).toHaveAttribute("aria-label", /only you have access/i);
      expect(await documentLock.evaluate((node) => getComputedStyle(node).color)).toBe(
        "rgb(185, 64, 47)",
      );

      // Inviting someone turns the lock back to its muted color.
      await owner.getByRole("button", { name: "Access", exact: true }).click();
      const documentAccess = owner.getByRole("dialog", { name: "Document access" });
      await expect(documentAccess).toBeVisible();
      await documentAccess.getByRole("checkbox", { name: `Allow ${guestName}` }).check();
      await documentAccess.getByRole("button", { name: "Save access" }).click();
      await expect(documentAccess).toBeHidden();
      await expect(documentLock).not.toHaveClass(/is-sole-access/);

      // Folders use the same rule.
      await createFolder(owner, folderName);
      await openRowMenu(owner, folderName);
      await owner.getByRole("menuitem", { name: "Access…" }).click();
      const folderAccess = owner.getByRole("dialog", { name: "Folder access" });
      await expect(folderAccess).toBeVisible();
      await folderAccess.getByRole("radio", { name: /Only people with access/ }).check();
      await folderAccess.getByRole("button", { name: "Save access" }).click();
      await expect(folderAccess).toBeHidden();

      const folderRow = owner
        .locator(".sidebar .tree-row.tree-folder")
        .filter({ hasText: folderName })
        .first();
      const folderLock = folderRow.locator(".tree-lock");
      await expect(folderLock).toHaveClass(/is-sole-access/);
      expect(await folderLock.evaluate((node) => getComputedStyle(node).color)).toBe(
        "rgb(185, 64, 47)",
      );

      // Sharing the folder with someone clears the red lock.
      await openRowMenu(owner, folderName);
      await owner.getByRole("menuitem", { name: "Access…" }).click();
      await expect(folderAccess).toBeVisible();
      await folderAccess.getByRole("checkbox", { name: `Allow ${guestName}` }).check();
      await folderAccess.getByRole("button", { name: "Save access" }).click();
      await expect(folderAccess).toBeHidden();
      await expect(folderLock).not.toHaveClass(/is-sole-access/);
    } finally {
      await ownerContext.close();
      await guestContext.close();
    }
  });
});

test.describe("responsive layout", () => {
  test("works at 360px without overflow and the sidebar behaves as a drawer", async ({ page }) => {
    test.setTimeout(90_000);
    const username = uniqueName("e2e_mobile_");
    const title = uniqueName("Phone note ");
    await page.setViewportSize({ width: 360, height: 740 });

    await page.goto("/");
    await expect(page.getByRole("tab", { name: "Create account" })).toBeVisible();
    const authOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(authOverflow).toBeLessThanOrEqual(1);

    await page.getByRole("tab", { name: "Create account" }).click();
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(page.locator(".app-shell")).toBeVisible({ timeout: 20_000 });
    const sidebar = page.locator(".sidebar");
    const openSidebar = page.getByRole("button", { name: "Open sidebar" });
    if (await openSidebar.isVisible().catch(() => false)) await openSidebar.click();
    await expect(sidebar).toBeVisible();
    await createDocument(page, title);
    await expect(page.locator(".editor-pane")).toBeVisible();
    await typeEditorLines(page, ["A short note written on a phone."]);

    const editorOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(editorOverflow).toBeLessThanOrEqual(1);

    // Drawer opens with focus inside, traps Tab, and Escape returns focus to the toggle.
    const openToggle = page.getByRole("button", { name: "Open sidebar" });
    await openToggle.focus();
    await page.keyboard.press("Enter");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Close sidebar" }).last()).toBeFocused();
    await expect(page.locator(".app-main")).toHaveAttribute("inert", "");
    await page.keyboard.press("Tab");
    await expect
      .poll(() => page.evaluate(() => document.querySelector(".sidebar")?.contains(document.activeElement)))
      .toBe(true);
    await expect(sidebar.getByText(title, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    await expect(page.locator(".app-main")).not.toHaveAttribute("inert", "");
    await expect(openToggle).toBeFocused();

    // Markdown is rendered inline on a narrow screen too, with no preview mode.
    await expect(page.locator(".view-switch")).toHaveCount(0);
    const heading = page.locator(".cm-md-h1").filter({ hasText: title });
    await expect(heading).toBeVisible();
    await expect(heading).not.toContainText("#");
  });
});
