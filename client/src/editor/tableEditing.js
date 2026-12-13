import { StateEffect, StateField } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { EditorView, ViewPlugin } from "@codemirror/view";

/*
 * Table editing on top of the inline renderer.
 *
 * The document stays markdown; everything here works on plain document
 * ranges, so Yjs and the collaborative undo manager see ordinary
 * transactions. The renderer (livePreview.js) uses parseTable/addColumn/
 * addRow for the widget, the slash menu uses buildTableMarkdown, and the
 * bindings below move the active cell with Tab, arrows and Enter.
 *
 * The active cell lives in its own state field instead of the document
 * selection: a table is one block replacement decoration, and CodeMirror
 * cannot park the native caret inside a replaced block. A selection inside
 * the table would leave the browser caret elsewhere, and CodeMirror would
 * read that parked caret back as the user's selection. So the field tracks
 * which cell is being edited, the widget highlights it, and typed input is
 * intercepted and applied to the cell's source range.
 */

function splitTableRow(line) {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|")) value = value.slice(0, -1);
  return value.split("|").map((cell) => cell.trim());
}

/** Cell text range within one line, or null when the segment is only whitespace. */
function cellRangeInLine(line, segmentStart, segmentEnd) {
  const text = line.slice(segmentStart, segmentEnd);
  if (text.trim() === "") return { start: segmentStart, end: segmentEnd };
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  return { start: segmentStart + lead, end: segmentEnd - trail };
}

/**
 * Parses a table source into rendered data plus the document ranges behind
 * it. Line and cell positions are relative to the start of `source`; the
 * caller adds the table's absolute offset. Leading/trailing empty segments
 * are dropped exactly like splitTableRow, so `cells` and `header`/`rows`
 * always describe the same cells.
 */
export function parseTable(source) {
  const lines = [];
  let offset = 0;
  for (const rawLine of source.split("\n")) {
    const text = rawLine.trim();
    if (text.length > 0) {
      const start = offset + (rawLine.length - rawLine.trimStart().length);
      lines.push({
        text,
        from: start,
        to: start + text.length,
        separator: lines.length === 1,
      });
    }
    offset += rawLine.length + 1;
  }
  if (lines.length === 0) return { header: [], align: [], rows: [], lines: [], cells: { header: [], rows: [] } };

  const header = splitTableRow(lines[0].text);
  const separator = lines.length > 1 ? splitTableRow(lines[1].text) : [];
  const align = header.map((_, index) => {
    const cell = separator[index] ?? "";
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });

  const cellsOfLine = (line) => {
    const segments = [];
    let start = 0;
    for (let i = 0; i < line.text.length; i += 1) {
      if (line.text[i] === "|") {
        segments.push({ start, end: i });
        start = i + 1;
      }
    }
    segments.push({ start, end: line.text.length });
    // Drop an empty first/last segment (the optional outer pipes), then map
    // the rest to trimmed cell ranges.
    const kept = segments.filter((segment, index) => {
      const text = line.text.slice(segment.start, segment.end);
      if (index === 0 && text.trim() === "") return false;
      if (index === segments.length - 1 && text.trim() === "") return false;
      return true;
    });
    return kept.map((segment) => {
      const range = cellRangeInLine(line.text, segment.start, segment.end);
      // Cell ranges are reported relative to the table source, so the line's
      // own offset inside the source has to be included.
      return { start: range.start + line.from, end: range.end + line.from };
    });
  };

  const rows = lines.slice(2).map((line) => splitTableRow(line.text));
  return {
    header,
    align,
    rows,
    lines,
    cells: {
      header: cellsOfLine(lines[0]),
      rows: lines.slice(2).map(cellsOfLine),
    },
  };
}

/** Flattened cells in reading order (header first), with absolute ranges. */
function cellGrid(parsed, base) {
  const grid = [];
  parsed.cells.header.forEach((range, col) => {
    grid.push({ row: -1, col, from: base + range.start, to: base + range.end });
  });
  parsed.cells.rows.forEach((rowRanges, row) => {
    rowRanges.forEach((range, col) => {
      grid.push({ row, col, from: base + range.start, to: base + range.end });
    });
  });
  return grid;
}

/** The cell identity of the cell being edited, or null when no cell is active. */
export const setTableCell = StateEffect.define();

export function cellValue(row, col, from, fresh = true) {
  return { row, col, from, fresh };
}

const tableCellField = StateField.define({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setTableCell)) return effect.value;
    }
    // Edits elsewhere shift the table; keep following it.
    if (value && transaction.docChanged) {
      return { ...value, from: transaction.changes.mapPos(value.from, 1) };
    }
    return value;
  },
});

/** The table node at a document position, or null when none contains it. */
function tableAt(state, pos) {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (node.name === "Table") return node;
    node = node.parent;
  }
  return null;
}

/**
 * The parsed table and cell grid behind the active cell, or null when no
 * cell is active or the stored cell no longer exists (the table was deleted
 * or restructured).
 */
function activeCellContext(view) {
  const value = view.state.field(tableCellField, false);
  if (!value) return null;
  const node = tableAt(view.state, value.from);
  if (!node) return null;
  const parsed = parseTable(view.state.doc.sliceString(node.from, node.to));
  const grid = cellGrid(parsed, node.from);
  const cell = grid.find((item) => item.row === value.row && item.col === value.col);
  if (!cell) return null;
  return { node, parsed, grid, cell, value };
}

/** The active cell for the renderer; only its identity and table offset matter. */
export function activeTableCell(state) {
  const value = state.field(tableCellField, false);
  return value ? { row: value.row, col: value.col, from: value.from } : null;
}

/** Whether a transaction moved the active cell, so the renderer must re-highlight. */
export function activeCellChanged(transaction) {
  const before = transaction.startState.field(tableCellField, false);
  const after = transaction.state.field(tableCellField, false);
  if ((before == null) !== (after == null)) return true;
  return Boolean(before && after && (before.row !== after.row || before.col !== after.col || before.from !== after.from));
}

function setCell(view, context, row, col) {
  view.dispatch({
    effects: setTableCell.of(cellValue(row, col, context.node.from)),
    scrollIntoView: true,
  });
}

function moveCell(view, delta) {
  const context = activeCellContext(view);
  if (!context) return false;
  const index = context.grid.findIndex(
    (item) => item.row === context.value.row && item.col === context.value.col,
  );
  const target = context.grid[index + delta];
  if (!target) return true;
  setCell(view, context, target.row, target.col);
  return true;
}

function moveRow(view, delta, consumeAtEdge = false) {
  const context = activeCellContext(view);
  if (!context) return false;
  const targetRow = context.value.row + delta;
  const candidates = context.grid.filter((item) => item.row === targetRow);
  // Enter consumes at the last row — a default Enter there would split the
  // cell's line and break the table. Arrow keys stay free to leave the table.
  if (candidates.length === 0) return consumeAtEdge;
  const target = candidates.reduce((best, item) =>
    Math.abs(item.col - context.value.col) < Math.abs(best.col - context.value.col) ? item : best,
  );
  setCell(view, context, target.row, target.col);
  return true;
}

/*
 * Typing while a cell is active. The native caret cannot sit inside the
 * table's replacement block, so plain input would land wherever the browser
 * parked it. Instead every insertion and deletion is intercepted and applied
 * to the active cell's source range.
 */

const INSERT_TYPES = new Set([
  "insertText",
  "insertReplacementText",
  "insertFromPaste",
  "insertFromComposition",
]);
const DELETE_TYPES = new Set([
  "deleteContentBackward",
  "deleteContentForward",
  "deleteWordBackward",
  "deleteWordForward",
  "deleteSoftLineBackward",
  "deleteHardLineBackward",
  "deleteSoftLineForward",
  "deleteHardLineForward",
]);

/** Cell text must not break the pipe structure: pipes escape, lines join. */
function sanitizeCellText(text) {
  return text.replace(/\|/gu, "\\|").replace(/[\r\n\u2028\u2029]+/gu, " ");
}

function insertIntoCell(view, context, raw) {
  const text = sanitizeCellText(raw);
  const { cell, value } = context;
  // A freshly entered cell is empty on screen; the first edit replaces its
  // source range, later edits append at the cell's end.
  const from = value.fresh ? cell.from : cell.to;
  view.dispatch({
    changes: { from, to: cell.to, insert: text },
    effects: value.fresh ? [setTableCell.of({ ...value, fresh: false })] : [],
    scrollIntoView: true,
  });
}

function deleteInCell(view, context, type) {
  const { cell } = context;
  // The insertion point always sits at the cell's end, so forward deletes
  // have nothing to remove.
  if (type.endsWith("Forward")) return true;
  let from = cell.from;
  if (!type.includes("Word") && !type.includes("Line")) {
    from = Math.max(cell.from, cell.to - 1);
  } else if (type.includes("Word")) {
    from = cell.to;
    const slice = (pos) => view.state.doc.sliceString(pos - 1, pos);
    while (from > cell.from && /\s/u.test(slice(from))) from -= 1;
    while (from > cell.from && !/\s/u.test(slice(from))) from -= 1;
  }
  if (from >= cell.to) return true;
  view.dispatch({ changes: { from, to: cell.to, insert: "" }, scrollIntoView: true });
  return true;
}

function tableBeforeInput(event, view) {
  if (!view.state.field(tableCellField, false)) return false;
  const context = activeCellContext(view);
  if (!context) return false;
  const type = event.inputType;
  if (INSERT_TYPES.has(type)) {
    const data = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
    event.preventDefault();
    if (data) insertIntoCell(view, context, data);
    return true;
  }
  // Composition text would render at the parked caret; swallow it and let
  // the committed insertFromComposition land in the cell.
  if (type === "insertCompositionText") {
    event.preventDefault();
    return true;
  }
  if (type === "deleteByCut" || type === "deleteByPaste") {
    event.preventDefault();
    return true;
  }
  if (DELETE_TYPES.has(type)) {
    event.preventDefault();
    return deleteInCell(view, context, type);
  }
  return false;
}

const tableCellModePlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.syncMode(view);
      // Clicking anywhere outside a table leaves cell editing; the widget's
      // own cells and handles keep the cell active.
      this.onDocumentMouseDown = (event) => {
        const target = event.target;
        if (target instanceof Node && target.closest(".cm-md-table-widget")) return;
        if (view.state.field(tableCellField, false)) {
          view.dispatch({ effects: setTableCell.of(null) });
        }
      };
      document.addEventListener("mousedown", this.onDocumentMouseDown, true);
    }

    update(update) {
      this.syncMode(update.view);
    }

    syncMode(view) {
      view.dom.classList.toggle("cm-table-cell-mode", Boolean(view.state.field(tableCellField, false)));
    }

    destroy() {
      document.removeEventListener("mousedown", this.onDocumentMouseDown, true);
      this.view.dom.classList.remove("cm-table-cell-mode");
    }
  },
);

/**
 * Adds a column to every line of the table. Lines without a trailing pipe
 * get one first, so ragged sources still grow instead of merging into the
 * last cell.
 */
export function addColumn(view, parsed, sourceFrom) {
  const changes = parsed.lines.map((line) => {
    const from = sourceFrom + line.to;
    const text = line.text;
    const needsPipe = !text.endsWith("|");
    return { from, insert: (needsPipe ? " |" : "") + (line.separator ? " --- |" : "  |") };
  });
  view.dispatch({ changes });
}

/** Appends an empty row of the header's width after the table's last line. */
export function addRow(view, parsed, sourceFrom) {
  const last = parsed.lines[parsed.lines.length - 1];
  if (!last) return;
  const columns = Math.max(parsed.header.length, 1);
  view.dispatch({
    changes: { from: sourceFrom + last.to, insert: "\n|" + "  |".repeat(columns) },
  });
}

/** Markdown for a table with `columns` columns and `bodyRows` empty rows. */
export function buildTableMarkdown(columns, bodyRows) {
  const emptyRow = "|" + "  |".repeat(columns);
  const lines = [emptyRow, "|" + " --- |".repeat(columns)];
  for (let index = 0; index < bodyRows; index += 1) lines.push(emptyRow);
  return lines.join("\n");
}

const tableNavigationBindings = [
  { key: "Tab", run: (view) => moveCell(view, 1) },
  { key: "Shift-Tab", run: (view) => moveCell(view, -1) },
  { key: "ArrowRight", run: (view) => moveCell(view, 1) },
  { key: "ArrowLeft", run: (view) => moveCell(view, -1) },
  { key: "ArrowDown", run: (view) => moveRow(view, 1) },
  { key: "ArrowUp", run: (view) => moveRow(view, -1) },
  { key: "Enter", run: (view) => moveRow(view, 1, true) },
  {
    key: "Escape",
    run: (view) => {
      if (!view.state.field(tableCellField, false)) return false;
      view.dispatch({ effects: setTableCell.of(null) });
      return true;
    },
  },
];

/** Raw key bindings for in-place table editing; spread before defaultKeymap. */
export const tableKeyBindings = tableNavigationBindings;

/** The table editing extension: cell field, input interception, mode class. */
export function tableEditing() {
  return [
    tableCellField,
    tableCellModePlugin,
    EditorView.domEventHandlers({ beforeinput: tableBeforeInput }),
  ];
}