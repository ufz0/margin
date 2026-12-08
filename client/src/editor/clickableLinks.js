import { ViewPlugin } from "@codemirror/view";
import {
  externalHref,
  isLinkLabelPosition,
  linkHref,
  linkNodeAt,
} from "./formatting.js";

/*
 * Rendered links behave like links. The mousedown is intercepted before
 * CodeMirror focuses the editor or moves the caret, so following a link never
 * drops the reader into editing the Markdown source.
 */
function openLinkAt(event, view) {
  if (event.button !== 0) return false;

  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos == null) return false;

  const node = linkNodeAt(view.state, pos);
  if (!node || !isLinkLabelPosition(view.state, node, pos)) return false;

  const href = externalHref(linkHref(view.state, node));
  if (!href) return false;

  event.preventDefault();
  event.stopPropagation();
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

export function clickableLinks() {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.view = view;
        this.suppressClick = false;
        this.openedAt = 0;
        this.onMouseDown = (event) => this.handleMouseDown(event);
        this.onClick = (event) => this.handleClick(event);
        view.dom.addEventListener("mousedown", this.onMouseDown, true);
        view.dom.addEventListener("click", this.onClick, true);
      }

      destroy() {
        this.view.dom.removeEventListener("mousedown", this.onMouseDown, true);
        this.view.dom.removeEventListener("click", this.onClick, true);
      }

      handleMouseDown(event) {
        this.suppressClick = false;
        if (!openLinkAt(event, this.view)) return;
        this.suppressClick = true;
        this.openedAt = Date.now();
      }

      handleClick(event) {
        if (!this.suppressClick) return;
        this.suppressClick = false;
        if (Date.now() - this.openedAt > 1000) return;
        event.preventDefault();
        event.stopPropagation();
      }
    },
  );
}
