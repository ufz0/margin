import { ViewPlugin } from "@codemirror/view";
import { buildTableMarkdown, cellValue, setTableCell } from "./tableEditing.js";

/*
 * The "/" command menu. Typing "/" on an otherwise empty line opens a small
 * popup under the cursor; the rest of the line filters the commands. Enter
 * or a click runs the selected one, Escape or moving away closes it.
 * Everything it inserts is a plain document change, so collaboration and
 * undo treat it like any other edit.
 */

function insertTable(view, from, to) {
  const markdown = buildTableMarkdown(2, 1);
  view.dispatch({
    changes: { from, to, insert: markdown },
    // Start editing the first cell so typing fills it immediately.
    effects: [setTableCell.of(cellValue(-1, 0, from))],
    scrollIntoView: true,
  });
  view.focus();
}

const COMMANDS = [
  {
    id: "table",
    name: "Table",
    description: "Insert a 2×2 table",
    keywords: "grid table",
    run: insertTable,
  },
];

const TRIGGER_PATTERN = /^\/[\w-]*$/;

class SlashMenu {
  constructor(view) {
    this.view = view;
    this.dom = document.createElement("div");
    this.dom.className = "cm-slash-menu";
    this.dom.setAttribute("role", "listbox");
    this.dom.setAttribute("aria-label", "Editor commands");
    this.dom.hidden = true;
    document.body.append(this.dom);
    this.isOpen = false;
    this.items = [];
    this.selectedIndex = 0;
    this.triggerFrom = 0;
    this.triggerTo = 0;
    this.suppressedPrefix = null;
    this.onOutsideMouseDown = (event) => {
      if (!this.dom.contains(event.target)) this.close();
    };
  }

  update(update) {
    if (!update.selectionSet && !update.docChanged) return;
    const state = update.state;
    const selection = state.selection.main;
    if (!selection || !selection.empty) {
      this.close();
      return;
    }
    const line = state.doc.lineAt(selection.head);
    const prefix = state.doc.sliceString(line.from, selection.head);
    if (!TRIGGER_PATTERN.test(prefix)) {
      this.close();
      return;
    }
    this.show(line.from, selection.head, prefix.slice(1).toLowerCase());
  }

  destroy() {
    document.removeEventListener("mousedown", this.onOutsideMouseDown, true);
    this.dom.remove();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dom.hidden = true;
    document.removeEventListener("mousedown", this.onOutsideMouseDown, true);
  }

  show(triggerFrom, triggerTo, query) {
    const items = COMMANDS.filter(
      (command) =>
        command.id.includes(query) ||
        command.name.toLowerCase().includes(query) ||
        command.keywords.includes(query),
    );
    if (items.length === 0) {
      this.close();
      return;
    }
    // Escape suppresses the menu until the typed query changes again.
    if (this.suppressedPrefix === query) return;
    this.suppressedPrefix = null;

    this.items = items;
    this.selectedIndex = 0;
    this.triggerFrom = triggerFrom;
    this.triggerTo = triggerTo;
    this.dom.replaceChildren(...items.map((command, index) => this.itemDom(command, index)));
    this.isOpen = true;
    // Layout reads are illegal during a plugin update, so positioning waits
    // for the next frame; revealing only after that keeps the menu from
    // flashing at 0,0.
    this.dom.hidden = true;
    requestAnimationFrame(() => {
      if (!this.isOpen) return;
      this.position();
      this.dom.hidden = false;
    });
    document.addEventListener("mousedown", this.onOutsideMouseDown, true);
  }

  itemDom(command, index) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `cm-slash-item${index === this.selectedIndex ? " is-selected" : ""}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", index === this.selectedIndex ? "true" : "false");
    const name = document.createElement("span");
    name.className = "cm-slash-item-name";
    name.textContent = command.name;
    const description = document.createElement("span");
    description.className = "cm-slash-item-desc";
    description.textContent = command.description;
    item.append(name, description);
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.run(index);
    });
    item.addEventListener("mouseenter", () => {
      this.selectedIndex = index;
      this.renderSelection();
    });
    return item;
  }

  renderSelection() {
    Array.from(this.dom.children).forEach((item, index) => {
      const selected = index === this.selectedIndex;
      item.classList.toggle("is-selected", selected);
      item.setAttribute("aria-selected", selected ? "true" : "false");
    });
  }

  position() {
    const coords = this.view.coordsAtPos(this.triggerTo);
    if (!coords) return;
    this.dom.style.left = "0px";
    this.dom.style.top = "0px";
    const rect = this.dom.getBoundingClientRect();
    const left = Math.max(8, Math.min(coords.left, window.innerWidth - rect.width - 8));
    const below = coords.bottom + 6;
    const top = below + rect.height > window.innerHeight - 8
      ? Math.max(8, coords.top - rect.height - 6)
      : below;
    this.dom.style.left = `${left}px`;
    this.dom.style.top = `${top}px`;
  }

  move(delta) {
    if (!this.isOpen) return false;
    const count = this.items.length;
    this.selectedIndex = (this.selectedIndex + delta + count) % count;
    this.renderSelection();
    return true;
  }

  runSelected() {
    if (!this.isOpen) return false;
    this.run(this.selectedIndex);
    return true;
  }

  handleEscape() {
    if (!this.isOpen) return false;
    const state = this.view.state;
    const line = state.doc.lineAt(state.selection.main.head);
    this.suppressedPrefix = state.doc.sliceString(line.from, state.selection.main.head).slice(1).toLowerCase();
    this.close();
    return true;
  }

  run(index) {
    const command = this.items[index];
    if (!command) return;
    const { triggerFrom, triggerTo } = this;
    this.close();
    command.run(this.view, triggerFrom, triggerTo);
  }
}

// view.plugin() resolves by the extension object fromClass returns, not by
// the class — keep a reference so the key bindings can reach the instance.
const slashMenuPlugin = ViewPlugin.fromClass(SlashMenu);

/** Raw key bindings for the menu; spread before defaultKeymap. */
export const slashKeyBindings = [
  { key: "Escape", run: (view) => view.plugin(slashMenuPlugin)?.handleEscape() ?? false },
  { key: "ArrowDown", run: (view) => view.plugin(slashMenuPlugin)?.move(1) ?? false },
  { key: "ArrowUp", run: (view) => view.plugin(slashMenuPlugin)?.move(-1) ?? false },
  { key: "Enter", run: (view) => view.plugin(slashMenuPlugin)?.runSelected() ?? false },
];

/** The menu's view plugin; its keys live in slashKeyBindings. */
export function slashCommands() {
  return [slashMenuPlugin];
}