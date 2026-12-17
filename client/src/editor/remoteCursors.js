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
 * widget and the theme class names keep behaving exactly as before — with one
 * visible addition: a remote label fades when the local caret is right next
 * to it, so it stops covering the line above the cursor. The fade is decided
 * from rendered coordinates, which CodeMirror only allows outside an update,
 * so it runs in a scheduled measure pass that toggles the classes directly
 * (see NEARBY_LABEL_X/Y and `cm-ySelectionInfoFaded` in editor.css).
 */

// Marks the empty transactions that only refresh the caret decorations.
const remoteCursorsRefresh = Annotation.define();

// Dedupes the scheduled proximity measurement across updates.
const PROXIMITY_MEASURE_KEY = "remote-cursor-proximity";

// The name label floats above the caret and covers the line before it. When
// the local caret sits right next to a remote one, that label fades out of
// the way. "Next to" is measured in rendered pixels: about one label width
// horizontally, and at most one line vertically (a heading line included).
const NEARBY_LABEL_X = 80;
const NEARBY_LABEL_Y = 40;

class RemoteCaretWidget extends WidgetType {
  constructor(clientId, color, name, faded) {
    super();
    this.clientId = clientId;
    this.color = color;
    this.name = name;
    this.faded = faded;
  }

  eq(other) {
    return (
      other.clientId === this.clientId &&
      other.color === this.color &&
      other.name === this.name
    );
  }

  toDOM() {
    const caret = document.createElement("span");
    caret.className = "cm-ySelectionCaret";
    caret.setAttribute("style", `background-color: ${this.color}; border-color: ${this.color}`);
    // The proximity measure pass finds each caret's label through this.
    caret.setAttribute("data-remote-cursor", this.clientId);
    // Word joiners keep the otherwise zero-width caret measurable in layout.
    caret.append("\u2060");
    const dot = document.createElement("div");
    dot.className = "cm-ySelectionCaretDot";
    caret.append(dot);
    caret.append("\u2060");
    const info = document.createElement("div");
    info.className = "cm-ySelectionInfo";
    // The last measurement's answer, so a caret that appears next to the
    // local one starts faded instead of flashing at full opacity.
    if (this.faded) info.classList.add("cm-ySelectionInfoFaded");
    info.textContent = this.name;
    caret.append(info);
    caret.append("\u2060");
    return caret;
  }

  // Keeps the same DOM node across renders; the fade class belongs to the
  // measure pass, so it is deliberately left untouched here.
  updateDOM(dom) {
    dom.setAttribute("style", `background-color: ${this.color}; border-color: ${this.color}`);
    dom.querySelector(".cm-ySelectionInfo").textContent = this.name;
    return true;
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
      // clientId -> whether the label is currently faded, from the last
      // measurement pass; new carets start with this so they do not flash.
      this._nearby = new Map();
      this._listener = ({ added, updated, removed }) => {
        const clients = added.concat(updated).concat(removed);
        if (clients.some((clientId) => clientId !== awareness.clientID)) {
          view.dispatch({ annotations: [remoteCursorsRefresh.of(true)] });
        }
      };
      awareness.on("change", this._listener);
      // A resize rewraps the text and moves the carets without a
      // transaction, so the measurement has to be rescheduled separately.
      this._resizeObserver = new ResizeObserver(() => this._scheduleProximityMeasure());
      this._resizeObserver.observe(view.contentDOM);
    }

    /**
     * @param {import("@codemirror/view").ViewUpdate} update
     */
    update(update) {
      this._broadcastLocalCursor(update);
      this.decorations = this._renderRemoteCursors();
      // Only transaction-driven updates reschedule; the measure pass itself
      // replants the plugins with an empty update, and scheduling from it
      // would keep the measure loop alive.
      if (update.transactions.length > 0) this._scheduleProximityMeasure();
    }

    destroy() {
      awareness.off("change", this._listener);
      this._resizeObserver.disconnect();
    }

    _scheduleProximityMeasure() {
      this.view.requestMeasure({
        key: PROXIMITY_MEASURE_KEY,
        read: (view) => this._measureNearby(view),
        write: (nearby, view) => this._applyNearby(nearby, view),
      });
    }

    /**
     * Maps every remote client to whether its caret is next to the local
     * one. Runs in the measure phase, where reading layout is allowed.
     */
    _measureNearby(view) {
      const nearby = new Map();
      const localCaret = view.coordsAtPos(view.state.selection.main.head);
      if (localCaret == null) return nearby;

      const doc = ytext.doc;
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const cursor = state?.cursor;
        if (cursor == null || cursor.head == null) return;
        const head = Y.createAbsolutePositionFromRelativePosition(cursor.head, doc);
        if (head == null || head.type !== ytext) return;
        const caret = view.coordsAtPos(head.index);
        if (caret == null) return;
        nearby.set(
          clientId,
          Math.abs(caret.left - localCaret.left) <= NEARBY_LABEL_X &&
            Math.abs(caret.top - localCaret.top) <= NEARBY_LABEL_Y,
        );
      });
      this._nearby = nearby;
      return nearby;
    }

    _applyNearby(nearby, view) {
      const carets = view.dom.querySelectorAll(".cm-ySelectionCaret[data-remote-cursor]");
      for (const caret of carets) {
        const clientId = Number(caret.getAttribute("data-remote-cursor"));
        const info = caret.querySelector(".cm-ySelectionInfo");
        if (info) info.classList.toggle("cm-ySelectionInfoFaded", nearby.get(clientId) === true);
      }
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

        // Initial fade state from the last measurement pass; the pass
        // itself keeps the class in sync afterwards.
        const faded = this._nearby.get(clientId) === true;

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
            widget: new RemoteCaretWidget(clientId, color, name, faded),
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