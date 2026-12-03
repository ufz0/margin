import { EditorView } from "@codemirror/view";
import {
  externalHref,
  isLinkLabelPosition,
  linkHref,
  linkNodeAt,
} from "./formatting.js";

/*
 * Rendered links behave like links: a click on the visible label opens the
 * destination in a new tab. Drag-selecting inside a link still selects text,
 * and clicking source markers while editing a line places the caret instead.
 */
function handleClick(event, view) {
  if (event.button !== 0) return false;

  const selection = view.state.selection.main;
  if (!selection.empty) return false;

  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos == null) return false;

  const node = linkNodeAt(view.state, pos);
  if (!node || !isLinkLabelPosition(view.state, node, pos)) return false;

  const href = externalHref(linkHref(view.state, node));
  if (!href) return false;

  event.preventDefault();
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

export function clickableLinks() {
  return EditorView.domEventHandlers({ click: handleClick });
}
