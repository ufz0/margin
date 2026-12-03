import { useEffect, useRef, useState } from "react";
import {
  Bold,
  Check,
  Code,
  Italic,
  Link,
  Strikethrough,
  X,
} from "../components/Icons.jsx";

const FORMAT_BUTTONS = [
  { kind: "bold", label: "Bold", Icon: Bold },
  { kind: "italic", label: "Italic", Icon: Italic },
  { kind: "strikethrough", label: "Strikethrough", Icon: Strikethrough },
  { kind: "code", label: "Inline code", Icon: Code },
];

export default function SelectionToolbar({
  toolbar,
  toolbarRef,
  onFormat,
  onApplyLink,
  onFocusEditor,
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState("");
  const inputRef = useRef(null);

  // Moving the selection to different text closes an open link field.
  useEffect(() => {
    setLinkOpen(false);
    setUrl("");
  }, [toolbar.from, toolbar.to]);

  useEffect(() => {
    if (!linkOpen) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [linkOpen]);

  const startLink = () => {
    setUrl(toolbar.active.linkHref || "");
    setLinkOpen(true);
  };

  const closeLink = () => {
    setLinkOpen(false);
    setUrl("");
    onFocusEditor();
  };

  const submitLink = (event) => {
    event.preventDefault();
    const value = url.trim();
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    onApplyLink(value);
    setLinkOpen(false);
    setUrl("");
  };

  // Keep the editor selection while pressing a formatting button. The URL
  // input is the one child that is allowed to take focus.
  const keepSelection = (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("input, textarea")) return;
    event.preventDefault();
  };

  return (
    <div
      ref={toolbarRef}
      className={`format-toolbar is-${toolbar.placement}`}
      style={{ left: toolbar.left, top: toolbar.top }}
      role="toolbar"
      aria-label="Text formatting"
      onMouseDown={keepSelection}
    >
      {linkOpen ? (
        <form className="format-link-form" onSubmit={submitLink}>
          <input
            ref={inputRef}
            className="format-link-input"
            type="text"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeLink();
              }
            }}
            placeholder="https://example.com"
            aria-label="Link URL"
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="submit"
            className="format-btn"
            aria-label="Apply link"
            title="Apply link"
          >
            <Check size={15} />
          </button>
          <button
            type="button"
            className="format-btn"
            aria-label="Cancel link"
            title="Cancel"
            onClick={closeLink}
          >
            <X size={15} />
          </button>
        </form>
      ) : (
        <>
          {FORMAT_BUTTONS.map(({ kind, label, Icon }) => (
            <button
              key={kind}
              type="button"
              className="format-btn"
              aria-label={label}
              aria-pressed={Boolean(toolbar.active[kind])}
              title={label}
              onClick={() => onFormat(kind)}
            >
              <Icon size={16} />
            </button>
          ))}
          <span className="format-sep" aria-hidden="true" />
          <button
            type="button"
            className="format-btn"
            aria-label={toolbar.active.link ? "Edit link" : "Add link"}
            aria-pressed={Boolean(toolbar.active.link)}
            title={toolbar.active.link ? "Edit link" : "Add link"}
            onClick={startLink}
          >
            <Link size={16} />
          </button>
        </>
      )}
    </div>
  );
}
