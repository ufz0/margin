import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const MENU_WIDTH = 212;
const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;
const ITEM_HEIGHT = 34;
const SEPARATOR_HEIGHT = 11;

function estimateMenuHeight(items) {
  return (
    10 +
    items.reduce((total, item) => total + (item.separator ? SEPARATOR_HEIGHT : ITEM_HEIGHT), 0)
  );
}

function placeMenu(anchorRect, width, height) {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  let left = anchorRect.right - width;
  if (left < VIEWPORT_MARGIN) left = anchorRect.left;
  left = Math.min(
    Math.max(left, VIEWPORT_MARGIN),
    Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
  );

  let top = anchorRect.bottom + MENU_GAP;
  if (top + height > viewportHeight - VIEWPORT_MARGIN) {
    top = anchorRect.top - height - MENU_GAP;
  }
  top = Math.min(
    Math.max(top, VIEWPORT_MARGIN),
    Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN),
  );

  return { top, left };
}

function fallbackRect() {
  return { left: VIEWPORT_MARGIN, right: VIEWPORT_MARGIN, top: VIEWPORT_MARGIN, bottom: VIEWPORT_MARGIN };
}

function pointRect(point) {
  const x = Number(point?.x) || VIEWPORT_MARGIN;
  const y = Number(point?.y) || VIEWPORT_MARGIN;
  return { left: x, right: x, top: y, bottom: y };
}

/**
 * A portal menu positioned from an anchor element or a pointer position.
 * Shared `.menu` primitives keep the visual language consistent with the rest
 * of the app. An optional header renders context above the items; it sits
 * outside the `role="menu"` element so the menu semantics stay clean.
 */
export default function SidebarMenu({ anchorEl, anchorPoint, label, items, header, onClose }) {
  const menuRef = useRef(null);
  const [position, setPosition] = useState(() => {
    const rect = anchorPoint
      ? pointRect(anchorPoint)
      : anchorEl?.getBoundingClientRect?.() ?? fallbackRect();
    return placeMenu(rect, MENU_WIDTH, estimateMenuHeight(items));
  });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const anchorRect = anchorPoint
      ? pointRect(anchorPoint)
      : anchorEl?.getBoundingClientRect();
    if (!anchorRect) return;
    const menuRect = menu.getBoundingClientRect();
    const next = placeMenu(anchorRect, menuRect.width, menuRect.height);
    setPosition((current) =>
      current.top === next.top && current.left === next.left ? current : next,
    );
  }, [anchorEl, anchorPoint, items.length]);

  useLayoutEffect(() => {
    const first = menuRef.current?.querySelector('[role="menuitem"]');
    first?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (menuRef.current?.contains(event.target)) return;
      if (anchorEl?.contains(event.target)) return;
      onClose();
    };

    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (anchorEl?.isConnected) anchorEl.focus({ preventScroll: true });
      onClose();
    };

    const handleScroll = (event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", onClose);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchorEl, onClose]);

  function handleKeyNavigation(event) {
    const menuItems = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]') ?? []);
    if (menuItems.length === 0) return;
    const currentIndex = menuItems.indexOf(document.activeElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      menuItems[(currentIndex + 1 + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      menuItems[(currentIndex - 1 + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      menuItems[menuItems.length - 1]?.focus();
    }
  }

  function handleSelect(item) {
    item.onSelect?.();
    onClose();
  }

  function handleBlur(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) onClose();
  }

  return createPortal(
    <div
      ref={menuRef}
      className="menu sidebar-menu"
      style={{ top: position.top, left: position.left }}
      onKeyDown={handleKeyNavigation}
      onBlur={handleBlur}
    >
      {header ? <div className="sidebar-menu-header">{header}</div> : null}
      <div role="menu" aria-label={label}>
        {items.map((item) =>
          item.separator ? (
            <div key={item.key} className="menu-sep" role="separator" />
          ) : (
            <MenuButton key={item.key} item={item} onSelect={handleSelect} />
          ),
        )}
      </div>
    </div>,
    document.body,
  );
}

function MenuButton({ item, onSelect }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`menu-item${item.danger ? " danger" : ""}`}
      onClick={() => onSelect(item)}
    >
      {Icon ? (
        <span className="menu-icon" aria-hidden="true">
          <Icon size={16} />
        </span>
      ) : null}
      <span className="sidebar-menu-label">{item.label}</span>
    </button>
  );
}
