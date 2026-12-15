import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { isLinkDestination } from "./formatting.js";

/*
 * Inline markdown renderer for CodeMirror.
 *
 * The document stays markdown on disk and in Yjs, but the editor decorates it so
 * headings, emphasis, links, lists, quotes, code, tasks, images and tables read
 * like a rendered document. The line that currently holds the cursor reveals its
 * own markers so the source stays editable without a separate write/preview mode.
 * Images are the exception: they always render as a picture, and clicking one
 * selects its markdown so it can be deleted or overwritten as a whole.
 */

const hide = Decoration.replace({});
const mutedMark = Decoration.mark({ class: "cm-md-mark" });
const inlineCode = Decoration.mark({ class: "cm-md-inline-code" });
const codeInfo = Decoration.mark({ class: "cm-md-code-info" });
const tablePipe = Decoration.mark({ class: "cm-md-table-pipe" });
const orderedMark = Decoration.mark({ class: "cm-md-ordered-mark" });

function activeLineSet(state) {
  const lines = new Set();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let line = first; line <= last; line += 1) lines.add(line);
  }
  return lines;
}

function nodeTouchesLines(state, activeLines, from, to) {
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(Math.max(from, to - 1)).number;
  for (let line = first; line <= last; line += 1) {
    if (activeLines.has(line)) return true;
  }
  return false;
}

function cursorAtBlockMarker(state, node) {
  const line = state.doc.lineAt(node.from);
  return state.selection.ranges.some(
    (range) => range.empty && range.head >= line.from && range.head <= node.to + 1,
  );
}

function plainInline(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1$2")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

function linkDecoration(state, node) {
  // A bare autolink URL node is its own destination; Link and Autolink
  // nodes carry the destination as a URL child.
  const urlNode = node.name === "URL" ? node : node.getChild("URL");
  let href = urlNode ? state.doc.sliceString(urlNode.from, urlNode.to).trim() : "";
  if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1).trim();
  return Decoration.mark({
    class: "cm-md-link",
    attributes: { title: href ? `Open ${href}` : "Open link" },
  });
}

function splitTableRow(line) {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|")) value = value.slice(0, -1);
  return value.split("|").map((cell) => cell.trim());
}

function parseTable(source) {
  const lines = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return { header: [], align: [], rows: [] };

  const header = splitTableRow(lines[0]);
  const separator = lines.length > 1 ? splitTableRow(lines[1]) : [];
  const align = header.map((_, index) => {
    const cell = separator[index] ?? "";
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });
  const rows = lines.slice(2).map(splitTableRow);
  return { header, align, rows };
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet";
    bullet.setAttribute("aria-hidden", "true");
    bullet.textContent = "•";
    return bullet;
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-rule";
    rule.setAttribute("aria-hidden", "true");
    return rule;
  }
}

class TaskWidget extends WidgetType {
  constructor(from, to, checked, interactive = true) {
    super();
    this.from = from;
    this.to = to;
    this.checked = checked;
    this.interactive = interactive;
  }

  eq(other) {
    return other.checked === this.checked && other.interactive === this.interactive;
  }

  toDOM(view) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-task-box";
    box.checked = this.checked;
    if (!this.interactive) {
      box.disabled = true;
      box.setAttribute("aria-label", this.checked ? "Completed task" : "Incomplete task");
      return box;
    }
    box.setAttribute("aria-label", this.checked ? "Mark task incomplete" : "Mark task complete");
    box.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    box.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({
        changes: {
          from: this.from,
          to: this.to,
          insert: this.checked ? "[ ]" : "[x]",
        },
      });
      view.focus();
    });
    return box;
  }

  ignoreEvent() {
    return !this.interactive;
  }
}

class TableWidget extends WidgetType {
  constructor(source, from, interactive = true) {
    super();
    this.source = source;
    this.from = from;
    this.interactive = interactive;
  }

  eq(other) {
    return (
      other.source === this.source &&
      other.from === this.from &&
      other.interactive === this.interactive
    );
  }

  toDOM(view) {
    const { header, align, rows } = parseTable(this.source);
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-widget";
    if (this.interactive) {
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "button");
      wrap.setAttribute("aria-label", "Rendered table. Click to edit the markdown.");
      wrap.title = "Click to edit this table";
    }

    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    header.forEach((cell, index) => {
      const th = document.createElement("th");
      th.textContent = plainInline(cell);
      th.style.textAlign = align[index] ?? "left";
      headRow.append(th);
    });
    thead.append(headRow);
    table.append(thead);

    if (rows.length > 0) {
      const tbody = document.createElement("tbody");
      rows.forEach((row) => {
        const tr = document.createElement("tr");
        header.forEach((_, index) => {
          const td = document.createElement("td");
          td.textContent = plainInline(row[index] ?? "");
          td.style.textAlign = align[index] ?? "left";
          tr.append(td);
        });
        tbody.append(tr);
      });
      table.append(tbody);
    }

    wrap.append(table);

    const edit = () => {
      view.dispatch({ selection: { anchor: this.from + 1 }, scrollIntoView: true });
      view.focus();
    };
    if (this.interactive) {
      wrap.addEventListener("mousedown", (event) => {
        event.preventDefault();
        edit();
      });
      wrap.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          edit();
        }
      });
    }

    return wrap;
  }

  ignoreEvent() {
    return !this.interactive;
  }
}

class ImageWidget extends WidgetType {
  constructor(source, alt, from, to, interactive = true) {
    super();
    this.source = source;
    this.alt = alt;
    this.from = from;
    this.to = to;
    this.interactive = interactive;
  }

  eq(other) {
    return (
      other.source === this.source &&
      other.alt === this.alt &&
      other.from === this.from &&
      other.to === this.to &&
      other.interactive === this.interactive
    );
  }

  toDOM(view) {
    const img = document.createElement("img");
    img.className = "cm-md-image";
    img.src = this.source;
    img.alt = this.alt;
    img.loading = "lazy";
    img.title = this.alt || "Image";
    if (this.interactive) {
      // Selecting the image's markdown keeps the widget on screen — the source
      // is never revealed — while leaving Backspace and typing to act on the
      // whole node.
      const select = () => {
        view.dispatch({
          selection: { anchor: this.from, head: this.to },
          scrollIntoView: true,
        });
        view.focus();
      };
      img.addEventListener("mousedown", (event) => {
        event.preventDefault();
        select();
      });
      img.addEventListener("keydown", (event) => {
        if (event.key === "Enter") select();
      });
    }
    return img;
  }

  ignoreEvent() {
    return !this.interactive;
  }
}

function buildDecorations(state, focused) {
  const activeLines = focused ? activeLineSet(state) : new Set();
  const interactive = state.field(liveInteractive, false)?.interactive !== false;
  const ranges = [];
  const lineClasses = new Map();
  let revealed = [];

  const addLineClass = (position, className) => {
    const line = state.doc.lineAt(position);
    let classes = lineClasses.get(line.from);
    if (!classes) {
      classes = new Set();
      lineClasses.set(line.from, classes);
    }
    classes.add(className);
  };

  const addLineClasses = (from, to, className) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(Math.max(from, to - 1)).number;
    for (let number = first; number <= last; number += 1) {
      addLineClass(state.doc.line(number).from, className);
    }
  };

  const isRevealed = (from, to) =>
    nodeTouchesLines(state, activeLines, from, to) ||
    revealed.some(([start, end]) => from >= start && from < end);

  const conceal = (from, to) => {
    if (to <= from) return;
    ranges.push(isRevealed(from, to) ? mutedMark.range(from, to) : hide.range(from, to));
  };

  syntaxTree(state).iterate({
    enter(reference) {
      const node = reference.node;
      const name = reference.name;

      if (/^ATXHeading[1-6]$/.test(name)) {
        const level = Number(name.slice(-1));
        addLineClass(node.from, "cm-md-heading");
        addLineClass(node.from, `cm-md-h${level}`);
        return true;
      }

      if (name === "SetextHeading1" || name === "SetextHeading2") {
        const level = name.endsWith("1") ? 1 : 2;
        addLineClass(node.from, "cm-md-heading");
        addLineClass(node.from, `cm-md-h${level}`);
        return true;
      }

      if (name === "HeaderMark") {
        // Block markers stay hidden even while editing. Put the cursor at the
        // start of the line to expose them, e.g. to change a heading level.
        if (cursorAtBlockMarker(state, node)) {
          ranges.push(mutedMark.range(node.from, node.to));
        } else {
          let end = node.to;
          if (state.doc.sliceString(end, end + 1) === " ") end += 1;
          ranges.push(hide.range(node.from, end));
        }
        return false;
      }

      if (name === "EmphasisMark" || name === "StrikethroughMark") {
        conceal(node.from, node.to);
        return false;
      }

      if (name === "InlineCode") {
        ranges.push(inlineCode.range(node.from, node.to));
        return true;
      }

      if (name === "CodeMark") {
        const fence = node.node.parent?.name === "FencedCode";
        if (fence) {
          if (cursorAtBlockMarker(state, node)) {
            ranges.push(mutedMark.range(node.from, node.to));
          } else {
            ranges.push(hide.range(node.from, node.to));
          }
        } else {
          conceal(node.from, node.to);
        }
        return false;
      }

      if (name === "CodeInfo") {
        ranges.push(codeInfo.range(node.from, node.to));
        return false;
      }

      if (name === "FencedCode") {
        const first = state.doc.lineAt(node.from).number;
        const last = state.doc.lineAt(node.to).number;
        for (let number = first; number <= last; number += 1) {
          const line = state.doc.line(number);
          let className = "cm-md-codeblock";
          if (number === first) className += " cm-md-codeblock-start";
          if (number === last) className += " cm-md-codeblock-end";
          addLineClass(line.from, className);
        }
        return true;
      }

      if (name === "Blockquote") {
        addLineClasses(node.from, node.to, "cm-md-quote");
        return true;
      }

      if (name === "QuoteMark") {
        if (cursorAtBlockMarker(state, node)) {
          ranges.push(mutedMark.range(node.from, node.to));
        } else {
          ranges.push(hide.range(node.from, node.to));
        }
        return false;
      }

      if (name === "Link" || name === "Autolink") {
        if (name === "Autolink" || !isRevealed(node.from, node.to)) {
          ranges.push(linkDecoration(state, node).range(node.from, node.to));
        }
        return true;
      }

      if (name === "Image") {
        // Images never reveal their markdown: the widget stays on screen with
        // the cursor on the line, and clicking it selects the node instead.
        const source = state.doc.sliceString(node.from, node.to);
        const match = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(source);
        if (!match) return true;
        ranges.push(
          Decoration.replace({
            widget: new ImageWidget(match[2], match[1], node.from, node.to, interactive),
          }).range(node.from, node.to),
        );
        return false;
      }

      if (name === "LinkMark" || name === "LinkTitle") {
        // Only inline links and autolinks hide their syntax — the label
        // stands in for it. The colon of a reference definition
        // (`[label]: url`) is ordinary text and stays visible.
        const parentName = node.node.parent?.name;
        if (parentName === "Link" || parentName === "Autolink") conceal(node.from, node.to);
        return false;
      }

      if (name === "URL") {
        const parentName = node.node.parent?.name;
        if (parentName === "Link") {
          // The destination of `[label](url)` is hidden because the label
          // stands in for it; a label that is itself a URL stays visible.
          if (isLinkDestination(state, node.node.parent, node.node)) {
            conceal(node.from, node.to);
          }
        } else if (
          parentName !== "Autolink" &&
          parentName !== "Image" &&
          parentName !== "LinkReference"
        ) {
          // A bare URL (a GFM autolink literal) is a link in its own right.
          ranges.push(linkDecoration(state, node).range(node.from, node.to));
        }
        return false;
      }

      if (name === "TaskMarker") {
        const checked = state.doc.sliceString(node.from, node.to).toLowerCase() === "[x]";
        addLineClass(node.from, "cm-md-task-line");
        if (cursorAtBlockMarker(state, node)) {
          ranges.push(mutedMark.range(node.from, node.to));
        } else {
          ranges.push(
            Decoration.replace({
              widget: new TaskWidget(node.from, node.to, checked, interactive),
            }).range(node.from, node.to),
          );
        }
        return false;
      }

      if (name === "ListMark") {
        const showMarker = cursorAtBlockMarker(state, node);
        const item = node.node.parent;
        const isTask = Boolean(item?.getChild("Task"));
        if (isTask) {
          ranges.push(
            showMarker
              ? mutedMark.range(node.from, node.to)
              : hide.range(node.from, node.to),
          );
          return false;
        }
        const list = item?.parent;
        if (list?.name === "BulletList") {
          ranges.push(
            showMarker
              ? mutedMark.range(node.from, node.to)
              : Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to),
          );
        } else {
          ranges.push(orderedMark.range(node.from, node.to));
        }
        return false;
      }

      if (name === "HorizontalRule") {
        addLineClass(node.from, "cm-md-rule-line");
        if (!isRevealed(node.from, node.to)) {
          ranges.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
        }
        return false;
      }

      if (name === "Table") {
        const active = nodeTouchesLines(state, activeLines, node.from, node.to);
        if (active) {
          revealed.push([node.from, node.to]);
          addLineClasses(node.from, node.to, "cm-md-table-raw");
          return true;
        }
        const from = state.doc.lineAt(node.from).from;
        const to = state.doc.lineAt(node.to).to;
        ranges.push(
          Decoration.replace({
            block: true,
            widget: new TableWidget(state.doc.sliceString(node.from, node.to), from, interactive),
          }).range(from, to),
        );
        return false;
      }

      if (name === "TableDelimiter") {
        ranges.push(tablePipe.range(node.from, node.to));
        return false;
      }

      return true;
    },
  });

  for (const [from, classes] of lineClasses) {
    ranges.push(Decoration.line({ class: [...classes].join(" ") }).range(from));
  }

  return Decoration.set(ranges, true);
}

const liveFocus = StateEffect.define();

const liveInteractive = StateField.define({
  create() {
    return { interactive: true };
  },
  update(value) {
    return value;
  },
});

const liveState = StateField.define({
  create(state) {
    return { focused: false, decorations: buildDecorations(state, false) };
  },
  update(value, transaction) {
    let focused = value.focused;
    for (const effect of transaction.effects) {
      if (effect.is(liveFocus)) focused = effect.value;
    }
    if (transaction.docChanged || transaction.selection || focused !== value.focused) {
      return { focused, decorations: buildDecorations(transaction.state, focused) };
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const focusWatcher = ViewPlugin.fromClass(
  class {
    update(update) {
      if (!update.focusChanged) return;
      const view = update.view;
      // Dispatching inside a plugin update is illegal; wait for the next frame.
      requestAnimationFrame(() => {
        if (!view.dom.isConnected) return;
        if (view.state.field(liveState).focused === view.hasFocus) return;
        view.dispatch({ effects: liveFocus.of(view.hasFocus) });
      });
    }
  },
);

export function liveMarkdown({ interactive = true } = {}) {
  return [
    liveInteractive.init(() => ({ interactive })),
    liveState,
    ...(interactive ? [focusWatcher] : []),
  ];
}
