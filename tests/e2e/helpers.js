import { expect } from "@playwright/test";

let counter = 0;

export function uniqueName(prefix) {
  counter += 1;
  const suffix = `${Date.now().toString(36)}${counter}${Math.random().toString(36).slice(2, 4)}`;
  return `${prefix}${suffix}`.slice(0, 32);
}

export const PASSWORD = "test-pass-1234";

export async function register(page, username, password = PASSWORD) {
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Create account" })).toBeVisible();
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.locator(".sidebar")).toBeVisible({ timeout: 20_000 });
}

export async function signIn(page, username, password = PASSWORD) {
  await page.goto("/");
  await expect(page.getByLabel("Username")).toBeVisible();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator(".sidebar")).toBeVisible({ timeout: 20_000 });
}

export async function signOut(page, username) {
  await page.getByRole("button", { name: `Account menu for ${username}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("tab", { name: "Sign in" })).toBeVisible({ timeout: 10_000 });
}

export async function createDocument(page, title) {
  const sidebar = page.locator(".sidebar");
  await sidebar.getByRole("button", { name: "New document", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New document" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Create document" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".doc-title")).toHaveValue(title);
}

export async function createFolder(page, name) {
  const sidebar = page.locator(".sidebar");
  await sidebar.getByRole("button", { name: "New folder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create folder" }).click();
  await expect(dialog).toBeHidden();
  await expect(sidebar.getByText(name, { exact: true })).toBeVisible();
}

export async function openRowMenu(page, name) {
  await page.getByRole("button", { name: `More actions for ${name}` }).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

export function editorContent(page) {
  return page.locator(".editor-host .cm-content");
}

export function modKey() {
  return process.platform === "darwin" ? "Meta" : "Control";
}

export async function focusEditorEnd(page) {
  const content = editorContent(page);
  await content.click();
  await page.keyboard.press(`${modKey()}+End`);
}

export async function typeEditorLines(page, lines) {
  await focusEditorEnd(page);
  for (const line of lines) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
}

/**
 * Inserts raw markdown in one input event. Useful for tables and code fences,
 * where per-keystroke typing triggers CodeMirror's list continuation behavior.
 */
export async function insertEditorText(page, text) {
  await focusEditorEnd(page);
  await page.keyboard.insertText(text);
}

export async function waitForEditorText(page, text, timeout = 15_000) {
  await expect
    .poll(
      async () => (await editorContent(page).textContent()) ?? "",
      { timeout, message: `editor should contain ${JSON.stringify(text)}` },
    )
    .toContain(text);
}
