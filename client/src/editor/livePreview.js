import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import {
  activeCellChanged,
  activeTableCell,
  addColumn,
  addRow,
  cellValue,
  parseTable,
  setTableCell,
} from "./tableEditing.js";

/*
 * Inline markdown renderer for CodeMirror.
 *
 * The document stays markdown on disk and in Yjs, but the editor decorates it so
 * headings, emphasis, links, lists, quotes, code, tasks, images and tables read
 * like a rendered document. The line that currently holds the cursor reveals its
 * own markers so the source stays editable without a separate write/preview mode.
 */

const hide = Decoration.replace({});
const mutedMark = Decoration.mark({ class: "cm-md-mark" });
const inlineCode = Decoration.mark({ class: "cm-md-inline-code" });
const codeInfo = Decoration.mark({ class: "cm-md-code-info" });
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
  const urlNode = node.getChild("URL");
  let href = urlNode ? state.doc.sliceString(urlNode.from, urlNode.to).trim() : "";
  if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1).trim();
  return Decoration.mark({
    class: "cm-md-link",
    attributes: { title: href ? `Open ${href}` : "Open link" },
  });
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

/*
 * Hidden block markers (`##`, `>`, fences, task boxes) vanish from the DOM
 * when the cursor is away from them. An empty replacement would leave no
 * coordinates at all inside its range, and CodeMirror's wrap-aware Home/End
 * hit-tests read those coordinates — a caret at the first visible character
 * could then resolve against the wrong line. A zero-width widget keeps the
 * range measurable while still showing nothing.
 */
class HiddenMarkerWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-hidden-marker";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
}

function hiddenMarker(from, to) {
  return Decoration.replace({ widget: new HiddenMarkerWidget() }).range(from, to);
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
  constructor(source, sourceFrom, interactive = true, activeCell = null) {
    super();
    this.source = source;
    this.sourceFrom = sourceFrom;
    this.interactive = interactive;
    this.activeCell = activeCell;
  }

  eq(other) {
    return (
      other.source === this.source &&
      other.sourceFrom === this.sourceFrom &&
      other.interactive === this.interactive &&
      (other.activeCell?.row ?? null) === (this.activeCell?.row ?? null) &&
      (other.activeCell?.col ?? null) === (this.activeCell?.col ?? null)
    );
  }

  toDOM(view) {
    const { header, align, rows } = parseTable(this.source);
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-widget";
    // Clicks on the widget must never move the native caret into the
    // replaced block; cells and handles handle their own input.
    wrap.addEventListener("mousedown", (event) => {
      if (!event.defaultPrevented) event.preventDefault();
    });
    const scroll = document.createElement("div");
    scroll.className = "cm-md-table-scroll";

    const isActive = (row, col) =>
      this.activeCell != null &&
      this.activeCell.row === row &&
      this.activeCell.col === col;

    // Clicking a cell puts the cursor on its source range; the widget is
    // rebuilt from the document on every change, so typing shows up in the
    // rendered cell right away and the source never appears.
    const fillCell = (element, text, rowIndex, index) => {
      element.textContent = plainInline(text);
      element.style.textAlign = align[index] ?? "left";
      if (isActive(rowIndex, index)) element.classList.add("is-active-cell");
      if (this.interactive) {
        element.title = "Click to edit this cell";
        element.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
          view.dispatch({
            effects: setTableCell.of(cellValue(rowIndex, index, this.sourceFrom)),
          });
          view.focus();
        });
      }
    };

    const table = document.createElement("table");
    table.setAttribute("aria-label", "Document table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    header.forEach((cell, index) => {
      const th = document.createElement("th");
      fillCell(th, cell, -1, index);
      headRow.append(th);
    });
    thead.append(headRow);
    table.append(thead);

    if (rows.length > 0) {
      const tbody = document.createElement("tbody");
      rows.forEach((row, rowIndex) => {
        const tr = document.createElement("tr");
        header.forEach((_, index) => {
          const td = document.createElement("td");
          fillCell(td, row[index] ?? "", rowIndex, index);
          tr.append(td);
        });
        tbody.append(tr);
      });
      table.append(tbody);
    }

    scroll.append(table);
    wrap.append(scroll);

    if (this.interactive) {
      if (this.activeCell) wrap.classList.add("has-active-cell");
      const addButton = (label, positionClass, run) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `cm-md-table-add ${positionClass}`;
        button.setAttribute("aria-label", label);
        button.title = label;
        button.textContent = "+";
        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          run();
        });
        return button;
      };
      wrap.append(
        addButton("Add column", "cm-md-table-add-col", () =>
          addColumn(view, parseTable(this.source), this.sourceFrom),
        ),
        addButton("Add row", "cm-md-table-add-row", () =>
          addRow(view, parseTable(this.source), this.sourceFrom),
        ),
      );
    }

    return wrap;
  }

  ignoreEvent() {
    return !this.interactive;
  }
}

class ImageWidget extends WidgetType {
  constructor(source, alt, from, interactive = true) {
    super();
    this.source = source;
    this.alt = alt;
    this.from = from;
    this.interactive = interactive;
  }

  eq(other) {
    return (
      other.source === this.source &&
      other.alt === this.alt &&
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
      img.addEventListener("mousedown", (event) => {
        event.preventDefault();
        view.dispatch({ selection: { anchor: this.from + 1 }, scrollIntoView: true });
        view.focus();
      });
      img.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          view.dispatch({ selection: { anchor: this.from + 1 }, scrollIntoView: true });
          view.focus();
        }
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
  // Tables stay rendered even while a cell is edited; the active cell
  // highlight replaces the caret a replacement decoration would hide.
  const activeCellIdentity = interactive ? activeTableCell(state) : null;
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
          ranges.push(hiddenMarker(node.from, end));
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
            ranges.push(hiddenMarker(node.from, node.to));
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
          ranges.push(hiddenMarker(node.from, node.to));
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
        if (isRevealed(node.from, node.to)) return true;
        const source = state.doc.sliceString(node.from, node.to);
        const match = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(source);
        if (!match) return true;
        ranges.push(
          Decoration.replace({
            widget: new ImageWidget(match[2], match[1], node.from, interactive),
          }).range(node.from, node.to),
        );
        return false;
      }

      if (name === "LinkMark" || name === "LinkTitle") {
        conceal(node.from, node.to);
        return false;
      }

      if (name === "URL") {
        const parent = node.node.parent;
        const parentSource = parent ? state.doc.sliceString(parent.from, node.from) : "";
        const isAutolink = parentSource.endsWith("<");
        const isImage = parent?.name === "Image";
        if (!isAutolink && !isImage) conceal(node.from, node.to);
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
              : hiddenMarker(node.from, node.to),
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
        const from = state.doc.lineAt(node.from).from;
        const to = state.doc.lineAt(node.to).to;
        let activeCell = null;
        if (activeCellIdentity && activeCellIdentity.from === node.from) {
          activeCell = { row: activeCellIdentity.row, col: activeCellIdentity.col };
        }
        ranges.push(
          Decoration.replace({
            block: true,
            widget: new TableWidget(
              state.doc.sliceString(node.from, node.to),
              node.from,
              interactive,
              activeCell,
            ),
          }).range(from, to),
        );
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
    if (
      transaction.docChanged ||
      transaction.selection ||
      focused !== value.focused ||
      activeCellChanged(transaction)
    ) {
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
