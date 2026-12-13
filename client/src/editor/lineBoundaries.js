import { EditorSelection } from "@codemirror/state";

/*
 * Home/End bindings.
 *
 * CodeMirror's built-in bindings resolve the visual line boundary with a
 * coordinate hit-test at the editor edge. On a line shorter than the editor
 * that hit-test can resolve past the line's end and onto the next line —
 * hidden block markers make this worse, because their ranges hold no text
 * of their own for the hit-test to anchor to. These bindings keep the
 * visual result whenever it stays on the cursor's line and fall back to the
 * logical line boundary otherwise, so Home/End never jump lines.
 */

function lineBoundary(view, forward, select) {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  let moved = view.moveToLineBoundary(range, forward);
  if (moved.head === range.head || view.state.doc.lineAt(moved.head).number !== line.number) {
    moved = view.moveToLineBoundary(range, forward, false);
  }
  // Same indentation rule as the standard bindings: Home stops at the end
  // of the indent first, End is unaffected.
  if (!forward && moved.head === line.from && line.length) {
    const indent = /^\s*/.exec(
      view.state.sliceDoc(line.from, Math.min(line.from + 100, line.to)),
    )[0].length;
    if (indent && range.head !== line.from + indent) {
      moved = EditorSelection.cursor(line.from + indent);
    }
  }
  view.dispatch({
    selection: select ? EditorSelection.range(range.anchor, moved.head) : moved,
    scrollIntoView: true,
  });
  return true;
}

/** Raw key bindings for line-boundary navigation; spread before defaultKeymap. */
export const lineBoundaryBindings = [
  {
    key: "Home",
    run: (view) => lineBoundary(view, false, false),
    shift: (view) => lineBoundary(view, false, true),
  },
  {
    key: "End",
    run: (view) => lineBoundary(view, true, false),
    shift: (view) => lineBoundary(view, true, true),
  },
];