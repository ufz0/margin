import * as Y from "yjs";
import { Annotation } from "@codemirror/state";
import { Decoration, ViewPlugin, WidgetType } from "@codemirror/view";

/**
 * Live carets and selections for everyone else in the document, drawn from
 * the awareness `cursor` field.
 *
 * This replaces the yRemoteSelections plugin of y-codemirror.next (MIT),
 * which yCollab would otherwise install, with one deliberate change: the
 * local caret is broadcast with left association (assoc -1) instead of the
 * library's default (assoc 0).
 *
 * Why: Yjs encodes a caret in the middle of an item as a synthetic id
 * (item clock + offset). When another editor inserts at exactly that offset,
 * the item is split and the right-hand piece is given the very id the caret
 * was pointing at, so the broadcast caret resolves to the character *after*
 * the insertion. Two users sharing a caret position therefore see it jump
 * past a newline the moment the other one presses Enter. With assoc -1 the
 * synthetic id names the character before the caret, the split no longer
 * aliases it, and the caret keeps its place.
 *
 * Everything else mirrors the library plugin so remote rendering, the caret
 * widget and the theme class names keep behaving exactly as before.
 */

// Marks the empty transactions that only refresh the caret decorations.
const remoteCursorsRefresh = Annotation.define();

class RemoteCaretWidget extends WidgetType {
  constructor(color, name) {
    super();
    this.color = color;
    this.name = name;
  }

  eq(other) {
    return other.color === this.color && other.name === this.name;
  }

  toDOM() {
    const caret = document.createElement("span");
    caret.className = "cm-ySelectionCaret";
    caret.setAttribute("style", `background-color: ${this.color}; border-color: ${this.color}`);
    // Word joiners keep the otherwise zero-width caret measurable in layout.
    caret.append("\u2060");
    const dot = document.createElement("div");
    dot.className = "cm-ySelectionCaretDot";
    caret.append(dot);
    caret.append("\u2060");
    const info = document.createElement("div");
    info.className = "cm-ySelectionInfo";
    info.textContent = this.name;
    caret.append(info);
    caret.append("\u2060");
    return caret;
  }

  get estimatedHeight() {
    return -1;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * @param {import("yjs").Text} ytext
 * @param {import("y-protocols/awareness").Awareness} awareness
 */
export function remoteCursors(ytext, awareness) {
  class RemoteCursorsPlugin {
    constructor(view) {
      this.view = view;
      this.decorations = Decoration.set([], true);
      this._listener = ({ added, updated, removed }) => {
        const clients = added.concat(updated).concat(removed);
        if (clients.some((clientId) => clientId !== awareness.clientID)) {
          view.dispatch({ annotations: [remoteCursorsRefresh.of(true)] });
        }
      };
      awareness.on("change", this._listener);
    }

    /**
     * @param {import("@codemirror/view").ViewUpdate} update
     */
    update(update) {
      this._broadcastLocalCursor(update);
      this.decorations = this._renderRemoteCursors();
    }

    destroy() {
      awareness.off("change", this._listener);
    }

    /**
     * @param {import("@codemirror/view").ViewUpdate} update
     */
    _broadcastLocalCursor(update) {
      const localState = awareness.getLocalState();
      if (localState == null) return;

      const hasFocus = update.view.hasFocus && update.view.dom.ownerDocument.hasFocus();
      const selection = hasFocus ? update.state.selection.main : null;
      const current = localState.cursor;
      const currentAnchor =
        current == null ? null : Y.createRelativePositionFromJSON(current.anchor);
      const currentHead = current == null ? null : Y.createRelativePositionFromJSON(current.head);

      if (selection != null) {
        // Left association: see the module header for why -1 instead of 0.
        const anchor = Y.createRelativePositionFromTypeIndex(ytext, selection.anchor, -1);
        const head = Y.createRelativePositionFromTypeIndex(ytext, selection.head, -1);
        if (
          current == null ||
          !Y.compareRelativePositions(currentAnchor, anchor) ||
          !Y.compareRelativePositions(currentHead, head)
        ) {
          awareness.setLocalStateField("cursor", { anchor, head });
        }
      } else if (current != null && hasFocus) {
        awareness.setLocalStateField("cursor", null);
      }
    }

    _renderRemoteCursors() {
      const view = this.view;
      const doc = ytext.doc;
      const decorations = [];

      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const cursor = state?.cursor;
        if (cursor == null || cursor.anchor == null || cursor.head == null) return;

        const anchor = Y.createAbsolutePositionFromRelativePosition(cursor.anchor, doc);
        const head = Y.createAbsolutePositionFromRelativePosition(cursor.head, doc);
        if (anchor == null || head == null || anchor.type !== ytext || head.type !== ytext) {
          return;
        }

        const { color = "#30bced", name = "Anonymous" } = state.user ?? {};
        const colorLight = state.user?.colorLight || `${color}33`;
        const start = Math.min(anchor.index, head.index);
        const end = Math.max(anchor.index, head.index);
        const startLine = view.state.doc.lineAt(start);
        const endLine = view.state.doc.lineAt(end);

        if (startLine.number === endLine.number) {
          decorations.push({
            from: start,
            to: end,
            value: Decoration.mark({
              attributes: { style: `background-color: ${colorLight}` },
              class: "cm-ySelection",
            }),
          });
        } else {
          decorations.push({
            from: start,
            to: startLine.from + startLine.length,
            value: Decoration.mark({
              attributes: { style: `background-color: ${colorLight}` },
              class: "cm-ySelection",
            }),
          });
          decorations.push({
            from: endLine.from,
            to: end,
            value: Decoration.mark({
              attributes: { style: `background-color: ${colorLight}` },
              class: "cm-ySelection",
            }),
          });
          for (let i = startLine.number + 1; i < endLine.number; i += 1) {
            const linePos = view.state.doc.line(i).from;
            decorations.push({
              from: linePos,
              to: linePos,
              value: Decoration.line({
                attributes: { style: `background-color: ${colorLight}`, class: "cm-yLineSelection" },
              }),
            });
          }
        }

        decorations.push({
          from: head.index,
          to: head.index,
          value: Decoration.widget({
            // A caret at the end of a selection is rendered outside the highlight.
            side: head.index - anchor.index > 0 ? -1 : 1,
            block: false,
            widget: new RemoteCaretWidget(color, name),
          }),
        });
      });

      return Decoration.set(decorations, true);
    }
  }

  return ViewPlugin.fromClass(RemoteCursorsPlugin, {
    decorations: (plugin) => plugin.decorations,
  });
}