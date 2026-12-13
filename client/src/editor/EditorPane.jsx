import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  keymap,
  placeholder,
} from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import {
  HighlightStyle,
  bracketMatching,
  syntaxHighlighting,
} from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import { tags } from "@lezer/highlight";
import { Folder, Download, Image as ImageIcon, Link, Loader, Lock, PanelLeft, Users } from "../components/Icons.jsx";
import { downloadMarkdown } from "../lib/download.js";
import { useCollaboration } from "./useCollaboration.js";
import { liveMarkdown } from "./livePreview.js";
import { slashCommands, slashKeyBindings } from "./slashCommands.js";
import { tableEditing, tableKeyBindings } from "./tableEditing.js";
import { lineBoundaryBindings } from "./lineBoundaries.js";
import { clickableLinks } from "./clickableLinks.js";
import { applyLink, selectionFormats, toggleInlineFormat } from "./formatting.js";
import { imageUploads, insertImageMarkdown } from "./imageSupport.js";
import SelectionToolbar from "./SelectionToolbar.jsx";
import AccessDialog from "../components/AccessDialog.jsx";
import ShareDialog from "../components/ShareDialog.jsx";
import UserAvatar from "../components/UserAvatar.jsx";
import ImageDialog from "./ImageDialog.jsx";
import "./editor.css";

export const markdownHighlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.heading,
      tags.heading1,
      tags.heading2,
      tags.heading3,
      tags.heading4,
      tags.heading5,
      tags.heading6,
    ],
    color: "var(--text)",
    fontWeight: "650",
  },
  {
    tag: tags.quote,
    color: "var(--syntax-quote)",
    fontStyle: "italic",
  },
  {
    tag: tags.link,
    color: "var(--syntax-link)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  {
    tag: tags.url,
    color: "var(--syntax-link)",
  },
  {
    tag: tags.monospace,
    color: "var(--syntax-code)",
  },
  {
    tag: [tags.processingInstruction, tags.meta, tags.labelName],
    color: "var(--text-muted)",
  },
  {
    tag: tags.strong,
    fontWeight: "650",
  },
  {
    tag: tags.emphasis,
    fontStyle: "italic",
  },
  {
    tag: tags.strikethrough,
    color: "var(--text-muted)",
    textDecoration: "line-through",
  },
  {
    tag: [tags.atom, tags.escape, tags.special(tags.content)],
    color: "var(--syntax-mark)",
  },
  {
    tag: [tags.keyword, tags.number, tags.bool, tags.null, tags.string, tags.character],
    color: "var(--syntax-code)",
  },
  {
    tag: tags.comment,
    color: "var(--text-muted)",
    fontStyle: "italic",
  },
  {
    tag: tags.contentSeparator,
    color: "var(--border-strong)",
  },
]);

export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--text)",
    fontSize: "17px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    height: "100%",
    padding: "0",
    overflow: "auto",
    fontFamily: "var(--font-serif)",
    lineHeight: "1.75",
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "780px",
    minHeight: "100%",
    margin: "0 auto",
    padding: "36px clamp(24px, 6vw, 64px) 160px",
    caretColor: "var(--accent)",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeft: "2px solid var(--accent)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--editor-selection) !important",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent !important",
  },
  "&.cm-focused .cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--accent) 5%, transparent) !important",
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "var(--accent-soft)",
    outline: "1px solid var(--border-strong)",
  },
  ".cm-selectionMatch": {
    backgroundColor: "var(--accent-soft)",
    borderRadius: "2px",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--accent-soft)",
    outline: "1px solid var(--accent-soft)",
    borderRadius: "2px",
  },
  ".cm-placeholder": {
    color: "var(--text-muted)",
  },
  ".cm-panels": {
    backgroundColor: "var(--surface)",
    color: "var(--text)",
  },
  ".cm-panels.cm-panels-top": {
    borderBottom: "1px solid var(--border)",
  },
  ".cm-panel.cm-search": {
    padding: "8px 12px",
    fontFamily: "var(--font-sans)",
    fontSize: "12.5px",
  },
  ".cm-panel.cm-search label": {
    fontSize: "12.5px",
  },
  ".cm-textfield": {
    padding: "4px 8px",
    border: "1px solid var(--border-strong)",
    borderRadius: "6px",
    backgroundColor: "var(--bg)",
    color: "var(--text)",
  },
  ".cm-button": {
    padding: "4px 8px",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    backgroundImage: "none",
    backgroundColor: "var(--bg-raised)",
    color: "var(--text)",
    fontSize: "12px",
  },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    borderRadius: "8px",
    backgroundColor: "var(--surface)",
    color: "var(--text)",
    boxShadow: "var(--shadow-pop)",
  },
});

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

function initialsFor(name) {
  const clean = String(name || "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length > 1) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function pluralize(count, singular, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

export default function EditorPane({
  document: doc,
  folderName,
  user,
  onRenameDocument,
  onAccessChanged,
  onToggleSidebar,
  sidebarOpen,
  theme,
}) {
  const { ytext, provider, text, collaborators, everSynced, connection } = useCollaboration({
    documentId: doc.id,
    user,
  });

  const isNarrow = useMediaQuery("(max-width: 760px)");

  const [title, setTitle] = useState(doc.title ?? "");
  const [titleState, setTitleState] = useState("idle");
  const [titleError, setTitleError] = useState("");
  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(0);
  const [imageError, setImageError] = useState("");

  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const workspaceRef = useRef(null);
  const toolbarRef = useRef(null);
  const pointerSelectingRef = useRef(false);
  const toolbarFrameRef = useRef(0);
  const initialSelectionRef = useRef(false);
  const titleFocusRef = useRef(false);
  const titleEscapedRef = useRef(false);
  const committedTitleRef = useRef(doc.title ?? "");
  const savingTitleRef = useRef(null);
  const savingRef = useRef(false);
  const titleSaveTokenRef = useRef(0);
  const titleErrorTimerRef = useRef(null);
  const [selectionToolbar, setSelectionToolbar] = useState(null);

  useEffect(() => {
    const incoming = doc.title ?? "";
    if (savingRef.current) return;
    committedTitleRef.current = incoming;
    if (titleFocusRef.current) return;
    setTitle(incoming);
    setTitleState("idle");
    setTitleError("");
  }, [doc.title]);

  useEffect(() => {
    return () => {
      if (titleErrorTimerRef.current !== null) {
        window.clearTimeout(titleErrorTimerRef.current);
      }
    };
  }, []);

  const syncSelectionToolbar = useCallback(() => {
    const view = viewRef.current;
    const workspace = workspaceRef.current;
    if (!view || !workspace || pointerSelectingRef.current) return;

    const selection = view.state.selection.main;
    if (selection.empty) {
      setSelectionToolbar(null);
      return;
    }

    const start = view.coordsAtPos(selection.from);
    const end = view.coordsAtPos(selection.to);
    if (!start && !end) {
      setSelectionToolbar(null);
      return;
    }

    const first = start ?? end;
    const last = end ?? start;
    const rect = workspace.getBoundingClientRect();
    const sameLine = !start || !end ? true : Math.abs(start.top - end.top) < 2;
    const anchorLeft = sameLine ? (first.left + last.right) / 2 : (first.left + first.right) / 2;
    // The widest toolbar (the link field) is about 300px, so keep its center
    // far enough from both edges to stay fully visible.
    const halfWidth = 150;
    const margin = 16;
    const minLeft = margin + halfWidth;
    const maxLeft = Math.max(minLeft, rect.width - margin - halfWidth);
    const left = Math.round(
      Math.min(Math.max(anchorLeft - rect.left, minLeft), maxLeft),
    );

    const spaceAbove = Math.min(first.top, last.top) - rect.top;
    const placement = spaceAbove >= 52 ? "above" : "below";
    const top =
      placement === "above"
        ? Math.round(Math.min(first.top, last.top) - rect.top - 8)
        : Math.round(Math.max(first.bottom, last.bottom) - rect.top + 8);

    const active = selectionFormats(view.state, selection.from, selection.to);

    setSelectionToolbar((previous) => {
      if (
        previous &&
        previous.from === selection.from &&
        previous.to === selection.to &&
        previous.left === left &&
        previous.top === top &&
        previous.placement === placement &&
        previous.active.bold === active.bold &&
        previous.active.italic === active.italic &&
        previous.active.strikethrough === active.strikethrough &&
        previous.active.code === active.code &&
        previous.active.link === active.link &&
        previous.active.linkHref === active.linkHref
      ) {
        return previous;
      }
      return {
        from: selection.from,
        to: selection.to,
        left,
        top,
        placement,
        active,
      };
    });
  }, []);

  const scheduleSelectionToolbar = useCallback(() => {
    if (toolbarFrameRef.current) return;
    toolbarFrameRef.current = requestAnimationFrame(() => {
      toolbarFrameRef.current = 0;
      syncSelectionToolbar();
    });
  }, [syncSelectionToolbar]);

  useEffect(() => {
    return () => {
      if (toolbarFrameRef.current) {
        cancelAnimationFrame(toolbarFrameRef.current);
        toolbarFrameRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    const release = () => {
      if (!pointerSelectingRef.current) return;
      pointerSelectingRef.current = false;
      scheduleSelectionToolbar();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [scheduleSelectionToolbar]);

  useEffect(() => {
    const hideOnOutsidePointer = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (hostRef.current?.contains(target) || toolbarRef.current?.contains(target)) return;
      setSelectionToolbar(null);
    };
    document.addEventListener("pointerdown", hideOnOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", hideOnOutsidePointer, true);
  }, []);

  const handleEditorPointerDown = useCallback(() => {
    pointerSelectingRef.current = true;
    setSelectionToolbar((current) => (current ? null : current));
  }, []);

  const handleEditorBlur = useCallback((event) => {
    const next = event.relatedTarget;
    if (next instanceof Node) {
      if (toolbarRef.current?.contains(next) || hostRef.current?.contains(next)) return;
    }
    setSelectionToolbar(null);
  }, []);

  const focusEditor = useCallback(() => {
    viewRef.current?.focus();
  }, []);

  const handleFormat = useCallback((kind) => {
    const view = viewRef.current;
    if (!view) return;
    toggleInlineFormat(view, kind);
    view.focus();
  }, []);

  const handleApplyLink = useCallback((href) => {
    const view = viewRef.current;
    if (!view) return;
    applyLink(view, href);
    view.focus();
  }, []);

  const handleImageUploadChange = useCallback((count) => {
    setUploadingImages(count);
  }, []);

  const handleImageError = useCallback((message) => {
    setImageError(String(message || "Couldn't upload that image."));
  }, []);

  const handleInsertImageUrl = useCallback(({ url, alt }) => {
    const view = viewRef.current;
    if (!view) return;
    insertImageMarkdown(view, { url, alt });
  }, []);

  useEffect(() => {
    if (!imageError) return undefined;
    const timer = window.setTimeout(() => setImageError(""), 8000);
    return () => window.clearTimeout(timer);
  }, [imageError]);

  useEffect(() => {
    if (!ytext || !provider || !hostRef.current) return undefined;

    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        EditorState.tabSize.of(2),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": "Markdown editor",
          spellcheck: "true",
          autocorrect: "on",
          autocapitalize: "sentences",
        }),
        placeholder("Start writing…"),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        highlightSelectionMatches(),
        syntaxHighlighting(markdownHighlightStyle),
        editorTheme,
        // yCollab supplies the collaborative undo manager, so its keymap
        // replaces CodeMirror's local history keymap. The slash-menu and
        // table bindings sit before defaultKeymap: both are guarded, and
        // they must win over its Tab/Enter/arrow handling while active.
        // lineBoundaryBindings replace defaultKeymap's Home/End for the
        // same reason the visual hit-test is not trustworthy here.
        keymap.of([
          ...searchKeymap,
          ...yUndoManagerKeymap,
          ...slashKeyBindings,
          ...tableKeyBindings,
          ...lineBoundaryBindings,
          ...defaultKeymap,
        ]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        liveMarkdown(),
        ...tableEditing(),
        slashCommands(),
        clickableLinks(),
        imageUploads({
          documentId: doc.id,
          onUploadChange: handleImageUploadChange,
          onError: handleImageError,
        }),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) scheduleSelectionToolbar();
        }),
        yCollab(ytext, provider.awareness),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setSelectionToolbar(null);

    const scheduleOnScroll = () => scheduleSelectionToolbar();
    view.scrollDOM.addEventListener("scroll", scheduleOnScroll, { passive: true });
    window.addEventListener("resize", scheduleOnScroll);

    return () => {
      view.scrollDOM.removeEventListener("scroll", scheduleOnScroll);
      window.removeEventListener("resize", scheduleOnScroll);
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
  }, [
    ytext,
    provider,
    scheduleSelectionToolbar,
    doc.id,
    handleImageUploadChange,
    handleImageError,
  ]);

  // Once the collaborative content arrives, start with the caret at the end
  // instead of revealing the first heading's markers on open.
  useEffect(() => {
    if (initialSelectionRef.current) return;
    const view = viewRef.current;
    if (!view || text.length === 0) return;
    initialSelectionRef.current = true;
    const selection = view.state.selection.main;
    if (selection.empty && selection.head === 0) {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    }
  }, [text]);

  useEffect(() => {
    if (initialLoadDone) return undefined;
    if (everSynced || connection.tone === "danger") {
      setInitialLoadDone(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setInitialLoadDone(true), 4000);
    return () => window.clearTimeout(timer);
  }, [initialLoadDone, everSynced, connection.tone]);

  const commitTitle = useCallback(async () => {
    const next = (title || "").trim() || "Untitled document";
    const previous = (committedTitleRef.current || "").trim() || "Untitled document";

    if (next === previous) {
      setTitle(next);
      setTitleState("idle");
      setTitleError("");
      return;
    }

    if (next === savingTitleRef.current) {
      setTitle(next);
      return;
    }

    savingTitleRef.current = next;
    savingRef.current = true;
    titleSaveTokenRef.current += 1;
    const token = titleSaveTokenRef.current;

    if (titleErrorTimerRef.current !== null) {
      window.clearTimeout(titleErrorTimerRef.current);
      titleErrorTimerRef.current = null;
    }

    setTitle(next);
    setTitleState("saving");
    setTitleError("");

    try {
      await onRenameDocument(next);
      if (token !== titleSaveTokenRef.current) return;
      committedTitleRef.current = next;
      savingTitleRef.current = null;
      savingRef.current = false;
      setTitleState("idle");
      if (!titleFocusRef.current) setTitle(next);
    } catch (error) {
      if (token !== titleSaveTokenRef.current) return;
      savingTitleRef.current = null;
      savingRef.current = false;
      committedTitleRef.current = previous;
      if (!titleFocusRef.current) setTitle(previous);
      setTitleState("error");
      setTitleError(
        error instanceof Error && error.message ? error.message : "Couldn't save title",
      );
      titleErrorTimerRef.current = window.setTimeout(() => {
        titleErrorTimerRef.current = null;
        setTitleState("idle");
        setTitleError("");
      }, 6000);
    }
  }, [title, onRenameDocument]);

  const handleTitleBlur = useCallback(() => {
    titleFocusRef.current = false;
    if (titleEscapedRef.current) {
      titleEscapedRef.current = false;
      return;
    }
    commitTitle();
  }, [commitTitle]);

  const handleTitleKeyDown = useCallback(
    (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.currentTarget.blur();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        titleEscapedRef.current = true;
        setTitle(committedTitleRef.current || "");
        setTitleState("idle");
        setTitleError("");
        event.currentTarget.blur();
      }
    },
    [],
  );

  const counts = useMemo(() => {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/u).length : 0;
    return { words, characters: text.length };
  }, [text]);

  const people =
    collaborators.length > 0
      ? collaborators
      : [
          {
            id: user?.id ?? "self",
            username: user?.username || "You",
            color: user?.color || "var(--accent)",
            clientId: "self",
          },
        ];

  const otherCount = people.filter((person) => person.id !== user?.id).length;
  const presenceLabel = otherCount === 0 ? "Only you" : `${otherCount + 1} editing`;
  const visiblePeople = people.slice(0, isNarrow ? 2 : 4);
  const extraPeople = people.length - visiblePeople.length;
  const showLoading = !initialLoadDone;
  const isOwner =
    user?.id != null && String(doc.createdBy) === String(user.id);

  return (
    <section className="editor-pane" data-color-mode={theme}>
      <header className="editor-topbar">
        <button
          type="button"
          className="icon-btn editor-sidebar-toggle"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
        >
          <PanelLeft size={18} />
        </button>

        <div className="doc-context">
          {folderName ? (
            <div className="doc-breadcrumb" title={folderName}>
              <Folder size={12} />
              <span>{folderName}</span>
            </div>
          ) : null}

          <div className="title-row">
            <input
              className="doc-title"
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onFocus={() => {
                titleFocusRef.current = true;
              }}
              onBlur={handleTitleBlur}
              onKeyDown={handleTitleKeyDown}
              placeholder="Untitled document"
              aria-label="Document title"
              maxLength={80}
              spellCheck={false}
              autoComplete="off"
            />
            {titleState !== "idle" ? (
              <span
                className={`title-note${titleState === "error" ? " is-error" : ""}`}
                title={titleState === "error" ? titleError : undefined}
                role="status"
                aria-live="polite"
              >
                {titleState === "saving" ? "Saving…" : "Couldn't save"}
              </span>
            ) : null}
          </div>
        </div>

        <div className="editor-topbar-right">
          <div className="editor-doc-actions">
            <button
              type="button"
              className="editor-action"
              onClick={() => setImageDialogOpen(true)}
              aria-label="Insert image"
              title="Insert image from URL"
            >
              <ImageIcon size={15} aria-hidden="true" />
              <span className="editor-action-label" aria-hidden="true">
                Image
              </span>
            </button>
            {isOwner ? (
              <button
                type="button"
                className="editor-action"
                onClick={() => setShareOpen(true)}
                aria-label="Share"
                title="Create a public link to this document"
                aria-haspopup="dialog"
              >
                <Link size={15} aria-hidden="true" />
                <span className="editor-action-label">Share</span>
              </button>
            ) : null}
            {doc.canManage ? (
              <button
                type="button"
                className="editor-action editor-action-access"
                onClick={() => setAccessOpen(true)}
                aria-label="Access"
                title="Manage who can see this document"
                aria-haspopup="dialog"
              >
                {doc.visibility === "restricted" ? (
                  <Lock size={15} aria-hidden="true" />
                ) : (
                  <Users size={15} aria-hidden="true" />
                )}
                <span className="editor-action-label">Access</span>
              </button>
            ) : null}
            <button
              type="button"
              className="editor-action"
              onClick={() => downloadMarkdown(title, text)}
              aria-label="Download Markdown"
              title="Download Markdown"
            >
              <Download size={15} aria-hidden="true" />
              <span className="editor-action-label" aria-hidden="true">
                Download
              </span>
            </button>
          </div>

          <div className="presence">
            <div className="avatar-stack collab-stack">
              {visiblePeople.map((person) => {
                const label =
                  person.id === user?.id ? `${person.username} (you)` : person.username;
                return (
                  <UserAvatar
                    key={person.id}
                    user={person}
                    size="sm"
                    className="collab-avatar"
                    initials={initialsFor(person.username)}
                    title={label}
                    ariaLabel={label}
                    role="img"
                    ariaHidden={false}
                  />
                );
              })}
              {extraPeople > 0 ? (
                <span
                  className="avatar sm collab-avatar collab-avatar-more"
                  title={`${extraPeople} more ${pluralize(extraPeople, "collaborator")}`}
                  aria-label={`${extraPeople} more ${pluralize(extraPeople, "collaborator")}`}
                  role="img"
                >
                  +{extraPeople}
                </span>
              ) : null}
            </div>
            <span className="presence-text">{presenceLabel}</span>
          </div>

          {connection.key !== "saved" ? (
            <span
              className={`conn-status tone-${connection.tone}`}
              title={connection.title}
              role="status"
              aria-label={`${connection.label}. ${connection.title}`}
            >
              <span className="conn-dot" aria-hidden="true" />
              <span className="conn-text">{connection.label}</span>
            </span>
          ) : null}
        </div>
      </header>

      <div className="editor-workspace" aria-busy={showLoading} ref={workspaceRef}>
        <div className="editor-column">
          <div
            className="editor-host"
            ref={hostRef}
            onPointerDown={handleEditorPointerDown}
            onBlur={handleEditorBlur}
          />
        </div>

        {selectionToolbar ? (
          <SelectionToolbar
            toolbar={selectionToolbar}
            toolbarRef={toolbarRef}
            onFormat={handleFormat}
            onApplyLink={handleApplyLink}
            onFocusEditor={focusEditor}
          />
        ) : null}

        {showLoading ? (
          <div className="editor-skeleton" aria-hidden="true">
            <div className="skeleton-sheet">
              <span className="skeleton-line is-title" />
              <span className="skeleton-line is-wide" />
              <span className="skeleton-line" />
              <span className="skeleton-line is-short" />
              <span className="skeleton-line" />
              <span className="skeleton-line is-medium" />
            </div>
          </div>
        ) : null}
      </div>

      <span className="sr-only" role="status" aria-live="polite">
        {showLoading ? "Loading document…" : ""}
      </span>

      <footer className="editor-footer">
        <div className="editor-footer-stats">
          <span>
            {counts.words} {pluralize(counts.words, "word")}
          </span>
          <span>
            {counts.characters} {pluralize(counts.characters, "character")}
          </span>
        </div>
        <div className="editor-footer-meta">
          {uploadingImages > 0 ? (
            <span className="editor-footer-hint" role="status">
              <Loader size={13} className="editor-spin" aria-hidden="true" />
              Uploading {uploadingImages === 1 ? "image" : `${uploadingImages} images`}…
            </span>
          ) : null}
          {imageError ? (
            <span className="editor-footer-error" role="alert" title={imageError}>
              {imageError}
            </span>
          ) : null}
          <span className="badge editor-footer-badge">Markdown</span>
        </div>
      </footer>

      {accessOpen ? (
        <AccessDialog
          kind="document"
          resource={doc}
          onClose={() => setAccessOpen(false)}
          onSaved={onAccessChanged}
        />
      ) : null}

      {shareOpen ? (
        <ShareDialog document={doc} onClose={() => setShareOpen(false)} />
      ) : null}

      {imageDialogOpen ? (
        <ImageDialog
          onClose={() => setImageDialogOpen(false)}
          onInsert={handleInsertImageUrl}
        />
      ) : null}
    </section>
  );
}
