const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkd)$/i;
const MAX_IMPORT_BYTES = 1024 * 1024;
const MAX_TITLE_LENGTH = 80;

/** True when a dragged file is Markdown, by extension or by MIME type. */
export function isMarkdownFile(file) {
  const name = typeof file?.name === "string" ? file.name : "";
  if (MARKDOWN_EXTENSION.test(name)) return true;
  const type = typeof file?.type === "string" ? file.type.toLowerCase() : "";
  return type === "text/markdown" || type === "text/x-markdown";
}

/** Uses the file name without its Markdown extension as the document title. */
export function markdownImportTitle(file) {
  const name = typeof file?.name === "string" ? file.name : "";
  const base = name.replace(MARKDOWN_EXTENSION, "").trim();
  return (base || "Untitled document").slice(0, MAX_TITLE_LENGTH);
}

/** Reads an uploaded Markdown file, guarding its size and stripping a BOM. */
export async function readMarkdownFile(file) {
  if (!isMarkdownFile(file)) {
    throw new Error("Only Markdown (.md) files can be imported.");
  }
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error(`${file.name} is larger than 1 MB.`);
  }
  const text = await file.text();
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
