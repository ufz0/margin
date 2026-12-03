import { ViewPlugin } from "@codemirror/view";
import { uploadDocumentImage } from "../lib/api.js";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function cleanAlt(value) {
  return String(value || "")
    .replace(/\s+/gu, " ")
    .replace(/[[\]]/gu, "")
    .trim()
    .slice(0, 120);
}

function altFromFilename(name) {
  const base = String(name || "").replace(/\.[^.]+$/u, "");
  return cleanAlt(base) || "Image";
}

function markdownDestination(url) {
  return /[()\s]/u.test(url) ? `<${url}>` : url;
}

function imageMarkdown(url, alt) {
  return `![${cleanAlt(alt) || "Image"}](${markdownDestination(url)})`;
}

function isImageFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith("image/")) return true;
  return !file.type && /\.(?:png|jpe?g|gif|webp)$/iu.test(file.name || "");
}

function uniqueFiles(files) {
  const seen = new Set();
  const result = [];
  for (const file of files) {
    if (!isImageFile(file) || seen.has(file)) continue;
    seen.add(file);
    result.push(file);
  }
  return result;
}

function clipboardImages(data) {
  if (!data) return [];
  const files = uniqueFiles(Array.from(data.files ?? []));
  if (files.length > 0) return files;

  const items = Array.from(data.items ?? []);
  return uniqueFiles(
    items
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter(Boolean),
  );
}

function droppedImages(data) {
  if (!data) return [];
  const files = uniqueFiles(Array.from(data.files ?? []));
  if (files.length > 0) return files;

  return uniqueFiles(
    Array.from(data.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter(Boolean),
  );
}

function isFileDrag(dataTransfer) {
  const types = dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function insertBlock(view, block) {
  if (!view.dom.isConnected) return false;
  const { state } = view;
  const selection = state.selection.main;
  const start = Math.min(selection.from, state.doc.length);
  const end = Math.min(selection.to, state.doc.length);
  const startLine = state.doc.lineAt(start);
  const endLine = state.doc.lineAt(end);
  const before = state.sliceDoc(startLine.from, start);
  const after = state.sliceDoc(end, endLine.to);
  const prefix = before.trim() ? "\n\n" : "";
  const suffix = after.trim() ? "\n\n" : "\n";

  view.dispatch({
    changes: { from: start, to: end, insert: `${prefix}${block}${suffix}` },
    selection: { anchor: start + prefix.length + block.length + suffix.length },
    scrollIntoView: true,
    userEvent: "input.paste",
  });
  view.focus();
  return true;
}

export function insertImageMarkdown(view, { url, alt = "" }) {
  if (!url) return false;
  insertBlock(view, imageMarkdown(url, alt));
  return true;
}

/**
 * Adds drag-and-drop and clipboard uploads to an editor. Uploaded images are
 * stored per document; external image URLs inserted through the image dialog
 * never touch the server.
 */
export function imageUploads({ documentId, onUploadChange, onError }) {
  let uploading = 0;

  const change = (delta) => {
    uploading = Math.max(0, uploading + delta);
    onUploadChange?.(uploading);
  };

  async function handleFiles(view, files) {
    const accepted = uniqueFiles(files);
    if (accepted.length === 0) return;

    const uploaded = [];
    for (const file of accepted) {
      if (file.size > MAX_UPLOAD_BYTES) {
        onError?.("Images must be 10 MB or smaller.");
        continue;
      }

      change(1);
      try {
        const data = await uploadDocumentImage(documentId, file);
        if (data?.image?.url) {
          uploaded.push({ url: data.image.url, alt: altFromFilename(file.name) });
        }
      } catch (error) {
        onError?.(
          error instanceof Error && error.message
            ? error.message
            : "Couldn't upload that image.",
        );
      } finally {
        change(-1);
      }
    }

    if (uploaded.length === 0) return;
    const block = uploaded.map(({ url, alt }) => imageMarkdown(url, alt)).join("\n\n");
    insertBlock(view, block);
  }

  const clearDropTarget = (view) => view.dom.classList.remove("is-image-drag");

  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.view = view;
        this.onDragEnter = (event) => this.handleDragEnter(event);
        this.onDragOver = (event) => this.handleDragOver(event);
        this.onDragLeave = (event) => this.handleDragLeave(event);
        this.onDrop = (event) => this.handleDrop(event);
        this.onPaste = (event) => this.handlePaste(event);

        view.dom.addEventListener("dragenter", this.onDragEnter, true);
        view.dom.addEventListener("dragover", this.onDragOver, true);
        view.dom.addEventListener("dragleave", this.onDragLeave, true);
        view.dom.addEventListener("drop", this.onDrop, true);
        view.dom.addEventListener("paste", this.onPaste, true);
      }

      destroy() {
        const view = this.view;
        view.dom.removeEventListener("dragenter", this.onDragEnter, true);
        view.dom.removeEventListener("dragover", this.onDragOver, true);
        view.dom.removeEventListener("dragleave", this.onDragLeave, true);
        view.dom.removeEventListener("drop", this.onDrop, true);
        view.dom.removeEventListener("paste", this.onPaste, true);
        clearDropTarget(view);
      }

      handleDragEnter(event) {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        this.view.dom.classList.add("is-image-drag");
      }

      handleDragOver(event) {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        this.view.dom.classList.add("is-image-drag");
      }

      handleDragLeave(event) {
        if (this.view.dom.contains(event.relatedTarget)) return;
        clearDropTarget(this.view);
      }

      handleDrop(event) {
        const files = droppedImages(event.dataTransfer);
        clearDropTarget(this.view);
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const position = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position != null) {
          this.view.dispatch({ selection: { anchor: position } });
        }
        this.view.focus();
        void handleFiles(this.view, files);
      }

      handlePaste(event) {
        const files = clipboardImages(event.clipboardData);
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        void handleFiles(this.view, files);
      }
    },
  );
}
