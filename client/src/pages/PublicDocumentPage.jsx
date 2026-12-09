import { useEffect, useMemo, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection } from "@codemirror/view";
import { syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { api } from "../lib/api.js";
import { Loader, Lock, LogoMark, Moon, Sun } from "../components/Icons.jsx";
import { clickableLinks } from "../editor/clickableLinks.js";
import { liveMarkdown } from "../editor/livePreview.js";
import {
  editorTheme,
  markdownHighlightStyle,
} from "../editor/EditorPane.jsx";
import "../editor/editor.css";
import "./public.css";

function publicDocumentId() {
  const match = window.location.pathname.match(/^\/s\/doc\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function countContent(content) {
  const trimmed = String(content || "").trim();
  return {
    words: trimmed ? trimmed.split(/\s+/u).length : 0,
    characters: String(content || "").length,
  };
}

export default function PublicDocumentPage({ documentId, theme, onToggleTheme }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const hostRef = useRef(null);
  const isDark = theme === "dark";
  const themeLabel = isDark ? "Switch to light theme" : "Switch to dark theme";
  const content = data?.content ?? "";
  const counts = useMemo(() => countContent(content), [content]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api(`/public/documents/${encodeURIComponent(documentId)}`)
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch((nextError) => {
        if (!cancelled) {
          setError(
            nextError?.status === 404
              ? "This link isn't available. The owner may have stopped sharing it."
              : nextError?.message || "Couldn't load this document.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [documentId]);

  useEffect(() => {
    const title = data?.document?.title
      ? `${data.document.title} — Margin`
      : "Margin";
    document.title = title;

    let robots = document.querySelector('meta[name="robots"]');
    if (!robots) {
      robots = document.createElement("meta");
      robots.setAttribute("name", "robots");
      document.head.append(robots);
    }
    robots.setAttribute("content", "noindex, nofollow");

    return () => {
      document.title = "Margin";
      robots?.remove();
    };
  }, [data?.document?.title]);

  useEffect(() => {
    if (loading || error || !hostRef.current) return undefined;

    const state = EditorState.create({
      doc: content,
      selection: { anchor: content.length },
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ "aria-label": "Shared document" }),
        drawSelection(),
        syntaxHighlighting(markdownHighlightStyle),
        editorTheme,
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        liveMarkdown({ interactive: false }),
        clickableLinks(),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    return () => view.destroy();
  }, [content, error, loading]);

  const title = data?.document?.title || "Shared document";

  return (
    <div className="public-page" data-color-mode={theme}>
      <header className="public-topbar">
        <div className="public-brand">
          <LogoMark size={28} />
          <span className="public-wordmark">Margin</span>
        </div>
        <span className="public-divider" aria-hidden="true" />
        <span className="public-doc-title" title={title}>
          {title}
        </span>
        <span className="public-badge">Public</span>
        <div className="public-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={themeLabel}
            title={themeLabel}
          >
            {isDark ? (
              <Moon size={17} data-theme-icon="moon" />
            ) : (
              <Sun size={17} data-theme-icon="sun" />
            )}
          </button>
          <a className="btn secondary sm" href="/">
            Open Margin
          </a>
        </div>
      </header>

      <main className="public-main">
        {loading ? (
          <div className="public-loading" role="status">
            <Loader size={22} className="public-spin" aria-hidden="true" />
            <span>Loading shared document…</span>
          </div>
        ) : error ? (
          <div className="public-error">
            <div className="public-error-card">
              <LogoMark size={42} />
              <h1>This link isn&apos;t available</h1>
              <p>{error}</p>
              <a className="btn secondary" href="/">
                Open Margin
              </a>
            </div>
          </div>
        ) : (
          <div className="public-editor" ref={hostRef} />
        )}
      </main>

      <footer className="public-footer">
        <span>
          {counts.words} {counts.words === 1 ? "word" : "words"}
          <span className="public-footer-sep" aria-hidden="true">·</span>
          {counts.characters} {counts.characters === 1 ? "character" : "characters"}
        </span>
        <span className="public-footer-note">
          <Lock size={12} aria-hidden="true" />
          Read-only public link
        </span>
      </footer>
    </div>
  );
}

export { publicDocumentId };
