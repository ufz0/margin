import { useEffect, useRef } from "react";

export const DEFAULT_SIDEBAR_WIDTH = 280;
export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 480;
const KEYBOARD_STEP = 16;
const MOBILE_QUERY = "(max-width: 900px)";

export function clampSidebarWidth(width) {
  const value = Number.isFinite(width) ? Math.round(width) : DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, value));
}

/**
 * Drag handle between the sidebar and the editor. Pointer capture is handled
 * through window listeners so the drag keeps working over the editor, and the
 * body class disables text selection while the pointer is held down.
 */
export default function SidebarResizer({ width, onResize, onReset }) {
  const dragRef = useRef(null);

  useEffect(
    () => () => {
      dragRef.current?.cleanup();
      dragRef.current = null;
    },
    [],
  );

  const handlePointerDown = (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (window.matchMedia(MOBILE_QUERY).matches) return;
    event.preventDefault();

    const startX = event.clientX;
    const startWidth = width;

    const handleMove = (moveEvent) => {
      onResize(clampSidebarWidth(startWidth + moveEvent.clientX - startX));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      window.removeEventListener("blur", cleanup);
      document.body.classList.remove("is-resizing-sidebar");
    };

    dragRef.current?.cleanup();
    dragRef.current = { cleanup };
    document.body.classList.add("is-resizing-sidebar");
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
    window.addEventListener("blur", cleanup);
  };

  const handleKeyDown = (event) => {
    let next = null;
    if (event.key === "ArrowLeft") next = width - KEYBOARD_STEP;
    else if (event.key === "ArrowRight") next = width + KEYBOARD_STEP;
    else if (event.key === "Home") next = MIN_SIDEBAR_WIDTH;
    else if (event.key === "End") next = MAX_SIDEBAR_WIDTH;
    if (next == null) return;

    event.preventDefault();
    onResize(clampSidebarWidth(next));
  };

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-controls="margin-sidebar"
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuemax={MAX_SIDEBAR_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={onReset}
    />
  );
}
