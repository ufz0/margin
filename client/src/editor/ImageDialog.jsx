import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Image as ImageIcon } from "../components/Icons.jsx";
import "./imageDialog.css";

function normalizeImageUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) return null;
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (
    !/^[a-z][a-z0-9+.-]*:/iu.test(value) &&
    !value.startsWith("/") &&
    !value.startsWith("./") &&
    !value.startsWith("../")
  ) {
    value = `https://${value}`;
  }

  try {
    const url = new URL(value, window.location.href);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function altFromUrl(value) {
  try {
    const url = new URL(value);
    const name = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
    return name.replace(/\.[^.]+$/u, "").replace(/[-_]+/gu, " ").trim();
  } catch {
    return "";
  }
}

export default function ImageDialog({ onClose, onInsert }) {
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState("");
  const [error, setError] = useState("");
  const headingId = useId();
  const descriptionId = useId();
  const urlId = useId();
  const altId = useId();
  const dialogRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeIndex = focusable.indexOf(document.activeElement);
      if (activeIndex === -1) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeIndex === 0) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeIndex === focusable.length - 1) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose]);

  function handleSubmit(event) {
    event.preventDefault();
    const normalized = normalizeImageUrl(url);
    if (!normalized) {
      setError("Enter a valid http(s) image URL.");
      inputRef.current?.focus();
      return;
    }

    onInsert({
      url: normalized,
      alt: alt.trim() || altFromUrl(normalized),
    });
    onClose();
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget) onClose();
  }

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog image-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
      >
        <h2 id={headingId}>Insert image from URL</h2>
        <p className="dialog-sub" id={descriptionId}>
          External images stay on the web and are not uploaded to Margin. Drop or paste an image
          into the document to upload it instead.
        </p>

        <form onSubmit={handleSubmit} noValidate>
          <div className="dialog-body image-dialog-fields">
            <div className="field">
              <label htmlFor={urlId}>Image URL</label>
              <input
                ref={inputRef}
                id={urlId}
                className="input"
                type="url"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (error) setError("");
                }}
                placeholder="https://example.com/photo.jpg"
                autoComplete="off"
                spellCheck="false"
                aria-invalid={error ? "true" : undefined}
              />
            </div>
            <div className="field">
              <label htmlFor={altId}>Alt text</label>
              <input
                id={altId}
                className="input"
                type="text"
                value={alt}
                onChange={(event) => setAlt(event.target.value)}
                placeholder="Describe the image"
                maxLength={120}
                autoComplete="off"
              />
            </div>
          </div>

          {error ? (
            <div className="form-error image-dialog-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="image-dialog-note">
            <ImageIcon size={15} aria-hidden="true" />
            <span>You can also drag an image file here or paste it directly into the editor.</span>
          </div>

          <div className="dialog-actions">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn primary">
              Insert image
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
