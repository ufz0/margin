import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api.js";
import { AlertCircle, Check, Copy, Globe, Loader } from "./Icons.jsx";
import "./share.css";

function errorMessage(error) {
  if (error && typeof error.message === "string" && error.message.trim()) {
    return error.message;
  }
  return "Something went wrong. Try again.";
}

export default function ShareDialog({ document: doc, onClose, onChanged }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [share, setShare] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const headingId = useId();
  const descriptionId = useId();
  const linkId = useId();
  const dialogRef = useRef(null);
  const linkRef = useRef(null);
  const copiedTimer = useRef(0);
  const title = String(doc?.title || "").trim() || "Untitled document";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    api(`/documents/${doc.id}/share`)
      .then((data) => {
        if (!cancelled) setShare(data.share ?? null);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [doc.id]);

  useEffect(() => {
    if (loading) return;
    const root = dialogRef.current;
    if (!root) return;
    const target = root.querySelector("[data-autofocus]") ?? root.querySelector("button");
    target?.focus({ preventScroll: true });
  }, [loading]);

  useEffect(() => {
    return () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (busy) return;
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
  }, [busy, onClose]);

  const publicUrl = share?.url ? new URL(share.url, window.location.origin).href : "";

  async function handleToggle() {
    if (busy || !share) return;
    setBusy(true);
    setActionError("");
    try {
      const data = await api(`/documents/${doc.id}/share`, {
        method: "PATCH",
        body: { enabled: !share.enabled },
      });
      setShare(data.share ?? { enabled: !share.enabled, url: `/s/doc/${doc.id}` });
      onChanged?.(data.share ?? null);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      linkRef.current?.focus();
      linkRef.current?.select();
      setActionError("Select the link and copy it manually.");
    }
  }

  function handleBackdrop(event) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  return createPortal(
    <div className="dialog-overlay" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className="dialog share-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        aria-busy={loading || busy || undefined}
      >
        <h2 id={headingId}>Share document</h2>
        <p className="dialog-sub" id={descriptionId}>
          Create a read-only public link to “{title}”. Only you, the owner, can turn it on or off.
        </p>

        {loading ? (
          <div className="share-loading" role="status">
            <Loader size={18} className="share-spin" aria-hidden="true" />
            Loading sharing settings…
          </div>
        ) : loadError ? (
          <>
            <div className="form-error share-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{loadError}</span>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn ghost" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : share ? (
          <>
            <div className={`share-status${share.enabled ? " is-on" : ""}`}>
              <span className="share-status-icon" aria-hidden="true">
                <Globe size={19} />
              </span>
              <div className="share-status-copy">
                <span className="share-status-title">
                  {share.enabled ? "Public link is on" : "Public link is off"}
                </span>
                <span className="share-status-hint">
                  {share.enabled
                    ? "Anyone with the link can view this document. They cannot edit it."
                    : "Only people with workspace access can open this document."}
                </span>
              </div>
              <button
                type="button"
                className={`btn sm ${share.enabled ? "ghost share-stop" : "primary"}`}
                onClick={handleToggle}
                disabled={busy}
                data-autofocus
              >
                {busy ? (
                  <Loader size={14} className="share-spin" aria-hidden="true" />
                ) : null}
                {share.enabled ? "Stop sharing" : "Create link"}
              </button>
            </div>

            {share.enabled ? (
              <div className="share-link-field">
                <label htmlFor={linkId}>Public link</label>
                <div className="share-link-row">
                  <input
                    ref={linkRef}
                    id={linkId}
                    className="input"
                    type="text"
                    value={publicUrl}
                    readOnly
                    onFocus={(event) => event.target.select()}
                  />
                  <button type="button" className="btn secondary" onClick={handleCopy}>
                    {copied ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className="hint">
                  This link works without signing in. Stop sharing to revoke it.
                </p>
              </div>
            ) : null}

            {actionError ? (
              <div className="form-error share-error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{actionError}</span>
              </div>
            ) : null}
          </>
        ) : null}

        {!loading && !loadError ? (
          <div className="dialog-actions">
            <button type="button" className="btn secondary" onClick={onClose}>
              Done
            </button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
