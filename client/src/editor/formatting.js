import { EditorSelection } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";

/*
 * Markdown formatting helpers used by the selection bubble and the link
 * click handler. Everything operates on the CodeMirror state so collaborative
 * edits flow through Yjs like any other keystroke.
 */

const INLINE_FORMATS = {
  bold: { node: "StrongEmphasis", mark: "EmphasisMark", marker: "**" },
  italic: { node: "Emphasis", mark: "EmphasisMark", marker: "*" },
  strikethrough: { node: "Strikethrough", mark: "StrikethroughMark", marker: "~~" },
  code: { node: "InlineCode", mark: "CodeMark", marker: "`" },
};

/**
 * Climb from a position in the syntax tree until a node of one of the given
 * names covers the whole selection. This keeps toggling scoped to formatting
 * that already wraps the selected text.
 */
export function coveringNode(state, from, to, names) {
  const wanted = typeof names === "string" ? [names] : names;
  let node = syntaxTree(state).resolveInner(from, 1);
  while (node) {
    if (node.from <= from && node.to >= to && wanted.includes(node.name)) return node;
    node = node.parent;
  }
  return null;
}

function directMarks(node, name) {
  const marks = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) marks.push(child);
  }
  return marks;
}

/**
 * Wrap the current selection in inline markdown markers, or remove the
 * markers when the selection is already formatted. Whitespace at the edges of
 * the selection is left outside the markers so `**bold**` stays valid.
 */
export function toggleInlineFormat(view, kind) {
  const format = INLINE_FORMATS[kind];
  if (!format) return false;

  const { state } = view;
  const selection = state.selection.main;
  if (selection.empty) return false;

  const formatted = coveringNode(state, selection.from, selection.to, format.node);
  if (formatted) {
    const marks = directMarks(formatted, format.mark);
    if (marks.length >= 2) {
      view.dispatch({
        changes: [
          { from: marks[0].from, to: marks[0].to },
          { from: marks[marks.length - 1].from, to: marks[marks.length - 1].to },
        ],
        userEvent: "delete.format",
        scrollIntoView: true,
      });
      return true;
    }
  }

  const selected = state.sliceDoc(selection.from, selection.to);
  const leading = selected.match(/^\s*/u)[0].length;
  const trailing = selected.match(/\s*$/u)[0].length;
  const from = selection.from + leading;
  const to = selection.to - trailing;
  if (to <= from) return false;

  view.dispatch({
    changes: [
      { from, insert: format.marker },
      { from: to, insert: format.marker },
    ],
    selection: EditorSelection.range(from + format.marker.length, to + format.marker.length),
    userEvent: "input.format",
    scrollIntoView: true,
  });
  return true;
}

/** The formatting currently applied to a selection, for toolbar button state. */
export function selectionFormats(state, from, to) {
  const linkNode = coveringNode(state, from, to, ["Link", "Autolink"]);
  return {
    bold: Boolean(coveringNode(state, from, to, INLINE_FORMATS.bold.node)),
    italic: Boolean(coveringNode(state, from, to, INLINE_FORMATS.italic.node)),
    strikethrough: Boolean(
      coveringNode(state, from, to, INLINE_FORMATS.strikethrough.node),
    ),
    code: Boolean(coveringNode(state, from, to, INLINE_FORMATS.code.node)),
    link: Boolean(linkNode),
    linkHref: linkNode ? linkHref(state, linkNode) : null,
  };
}

/**
 * Strip the optional angle brackets around a markdown destination (for
 * example `[label](<a b>)`) and return the plain destination.
 */
export function cleanDestination(raw) {
  let destination = String(raw || "").trim();
  if (destination.startsWith("<") && destination.endsWith(">")) {
    destination = destination.slice(1, -1).trim();
  }
  return destination;
}

function referenceLabel(state, node) {
  const marks = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark") marks.push(child);
  }
  const linkText =
    marks.length >= 2 ? state.sliceDoc(marks[0].to, marks[1].from) : "";

  const labelNode = node.getChild("LinkLabel");
  if (labelNode) {
    const raw = state.sliceDoc(labelNode.from, labelNode.to);
    const label = raw.slice(1, raw.endsWith("]") ? -1 : undefined).trim();
    if (label) return label;
  }
  return linkText;
}

function normalizeLabel(label) {
  return String(label || "").replace(/\s+/gu, " ").trim().toLowerCase();
}

function referenceHref(state, node) {
  const label = normalizeLabel(referenceLabel(state, node));
  if (!label) return null;

  let found = null;
  syntaxTree(state).iterate({
    enter(reference) {
      if (found || reference.name !== "LinkReference") return;
      const definition = reference.node;
      const labelNode = definition.getChild("LinkLabel");
      const urlNode = definition.getChild("URL");
      if (!labelNode || !urlNode) return;
      const rawLabel = state.sliceDoc(labelNode.from, labelNode.to);
      const defined = normalizeLabel(
        rawLabel.slice(1, rawLabel.endsWith("]") ? -1 : undefined),
      );
      if (defined === label) {
        found = cleanDestination(state.sliceDoc(urlNode.from, urlNode.to));
      }
    },
  });
  return found;
}

/**
 * Whether a Link's direct URL child is the link destination — the URL that
 * follows the `]` closing the label — rather than a label that is itself a
 * URL (`[https://a.com](https://b.com)`).
 */
export function isLinkDestination(state, linkNode, urlNode) {
  let labelClosed = false;
  for (let child = linkNode.firstChild; child; child = child.nextSibling) {
    if (child.from === urlNode.from && child.to === urlNode.to) return labelClosed;
    if (child.name === "LinkMark" && state.sliceDoc(child.from, child.to) === "]") {
      labelClosed = true;
    }
  }
  return false;
}

/** The destination URL child of a Link; null for reference-style links. */
function destinationUrl(state, linkNode) {
  for (let child = linkNode.firstChild; child; child = child.nextSibling) {
    if (child.name === "URL" && isLinkDestination(state, linkNode, child)) return child;
  }
  return null;
}

/** A URL node that is a GFM autolink literal typed on its own, rather than
 *  the destination of a link, an image, or a reference definition. */
function isBareAutolink(node) {
  const parentName = node.parent?.name;
  return (
    parentName !== "Link" &&
    parentName !== "Autolink" &&
    parentName !== "Image" &&
    parentName !== "LinkReference"
  );
}

/** Resolve the destination for a Link, Autolink, or bare autolink URL node. */
export function linkHref(state, node) {
  if (node.name === "URL") {
    // A GFM autolink literal is its own destination; `www.` addresses open
    // with the scheme GitHub prepends when it autolinks them.
    const destination = state.sliceDoc(node.from, node.to).trim();
    return /^www\./iu.test(destination) ? `http://${destination}` : destination;
  }
  if (node.name === "Link") {
    const direct = destinationUrl(state, node);
    if (direct) return cleanDestination(state.sliceDoc(direct.from, direct.to));
    return referenceHref(state, node);
  }
  const direct = node.getChild("URL");
  if (direct) return cleanDestination(state.sliceDoc(direct.from, direct.to));
  return null;
}

/** Innermost Link, Autolink, or bare autolink URL node at a document position. */
export function linkNodeAt(state, pos) {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (node.name === "Link" || node.name === "Autolink") return node;
    if (node.name === "URL" && isBareAutolink(node)) return node;
    node = node.parent;
  }
  return null;
}

/**
 * Whether a click at `pos` lands on a link's visible label. Clicking hidden
 * source such as the destination URL or brackets while editing a line should
 * place the caret instead of opening the browser.
 */
export function isLinkLabelPosition(state, node, pos) {
  if (node.name === "Autolink") return true;
  const urlNode =
    node.name === "Link" ? destinationUrl(state, node) : node.getChild("URL");
  if (urlNode && pos >= urlNode.from && pos < urlNode.to) return false;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark" && pos >= child.from && pos < child.to) return false;
  }
  return true;
}

/** Turn a user-entered link target into a markdown destination. */
export function normalizeLinkInput(raw) {
  let value = String(raw || "").trim();
  if (!value) return null;
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return null;
  if (value.startsWith("//")) value = `https:${value}`;
  if (
    !/^[a-z][a-z0-9+.-]*:/iu.test(value) &&
    !value.startsWith("#") &&
    !value.startsWith("/") &&
    !value.startsWith("./") &&
    !value.startsWith("../")
  ) {
    value = `https://${value}`;
  }
  if (/^(?:javascript|data|vbscript):/iu.test(value)) return null;
  return value;
}

/** A URL that is safe to hand to `window.open`. Relative links resolve to the app. */
export function externalHref(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) return `mailto:${value}`;
  try {
    const url = new URL(value, window.location.href);
    if (!["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function wrapLink(view, href) {
  const { state } = view;
  const selection = state.selection.main;
  const selected = state.sliceDoc(selection.from, selection.to);
  const leading = selected.match(/^\s*/u)[0].length;
  const trailing = selected.match(/\s*$/u)[0].length;
  const from = selection.from + leading;
  const to = selection.to - trailing;
  if (to <= from) return false;

  const label = state.sliceDoc(from, to).replace(/\n/gu, " ");
  const insert = `[${label}](${href})`;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.range(from + 1, from + 1 + label.length),
    userEvent: "input.format",
    scrollIntoView: true,
  });
  return true;
}

/**
 * Apply a link to the current selection. If the selection is already inside a
 * link, its destination is updated instead of nesting a second link.
 */
export function applyLink(view, rawHref) {
  const href = normalizeLinkInput(rawHref);
  if (!href) return false;

  const { state } = view;
  const selection = state.selection.main;
  if (selection.empty) return false;

  const node = coveringNode(state, selection.from, selection.to, ["Link", "Autolink"]);
  if (node) {
    const urlNode = node.getChild("URL");
    if (urlNode) {
      view.dispatch({
        changes: { from: urlNode.from, to: urlNode.to, insert: href },
        userEvent: "input.format",
        scrollIntoView: true,
      });
      return true;
    }
  }

  return wrapLink(view, href);
}
