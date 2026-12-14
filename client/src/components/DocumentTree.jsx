import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  MoreHorizontal,
} from "./Icons.jsx";

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compareFolderNames(a, b) {
  return collator.compare(String(a?.name ?? ""), String(b?.name ?? ""));
}

function compareTitles(a, b) {
  return collator.compare(String(a?.title ?? ""), String(b?.title ?? ""));
}

function timestampOf(document) {
  const value = document?.updatedAt;
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function compareDocuments(a, b) {
  const aTime = timestampOf(a);
  const bTime = timestampOf(b);
  if (aTime == null && bTime != null) return 1;
  if (aTime != null && bTime == null) return -1;
  if (aTime != null && bTime != null && aTime !== bTime) return bTime - aTime;
  return compareTitles(a, b);
}

export function folderDisplayName(folder) {
  return String(folder?.name ?? "").trim() || "Untitled folder";
}

export function documentDisplayTitle(document) {
  return String(document?.title ?? "").trim() || "Untitled document";
}

/**
 * Builds a cycle-safe folder index from the flat tree.
 * Folders that point at a missing parent become roots; every folder in a cycle
 * is promoted to a root so rendering can never recurse forever.
 */
function createFolderIndex(folders) {
  const foldersById = new Map();
  const list = Array.isArray(folders) ? folders : [];

  for (const folder of list) {
    if (!folder || folder.id == null) continue;
    foldersById.set(String(folder.id), folder);
  }

  const parentById = new Map();
  for (const [id, folder] of foldersById) {
    const parentId = folder.parentId == null ? null : String(folder.parentId);
    parentById.set(id, parentId && foldersById.has(parentId) ? parentId : null);
  }

  // A folder is in a cycle only when walking its parent chain returns to itself.
  const inCycle = new Set();
  for (const id of foldersById.keys()) {
    const seen = new Set([id]);
    let cursor = parentById.get(id);
    while (cursor) {
      if (cursor === id) {
        inCycle.add(id);
        break;
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = parentById.get(cursor) ?? null;
    }
  }

  const childrenByFolder = new Map();
  const rootFolders = [];
  for (const id of foldersById.keys()) childrenByFolder.set(id, []);

  for (const [id, folder] of foldersById) {
    const parentId = inCycle.has(id) ? null : parentById.get(id);
    const effectiveParent =
      parentId && parentId !== id && childrenByFolder.has(parentId) ? parentId : null;
    parentById.set(id, effectiveParent);

    if (effectiveParent) childrenByFolder.get(effectiveParent).push(folder);
    else rootFolders.push(folder);
  }

  rootFolders.sort(compareFolderNames);
  for (const children of childrenByFolder.values()) children.sort(compareFolderNames);

  return { foldersById, parentById, childrenByFolder, rootFolders };
}

function createDocumentIndex(documents, foldersById) {
  const rootDocuments = [];
  const documentsByFolder = new Map();
  const documentsById = new Map();
  for (const id of foldersById.keys()) documentsByFolder.set(id, []);

  for (const document of Array.isArray(documents) ? documents : []) {
    if (!document) continue;
    if (document.id != null) documentsById.set(String(document.id), document);
    const rawFolderId = document.folderId == null ? null : String(document.folderId);
    const folderId = rawFolderId && foldersById.has(rawFolderId) ? rawFolderId : null;
    if (folderId) documentsByFolder.get(folderId).push(document);
    else rootDocuments.push(document);
  }

  rootDocuments.sort(compareDocuments);
  for (const list of documentsByFolder.values()) list.sort(compareDocuments);

  return { rootDocuments, documentsByFolder, documentsById };
}

function flattenFolderOptions(index) {
  const options = [];
  const visited = new Set();

  const walk = (folders, depth) => {
    for (const folder of folders) {
      const id = String(folder.id);
      if (visited.has(id)) continue;
      visited.add(id);
      options.push({ folder, depth });
      const children = index.childrenByFolder.get(id) ?? [];
      if (children.length) walk(children, depth + 1);
    }
  };

  walk(index.rootFolders, 0);

  // Defensive fallback for malformed data that left a folder unreachable.
  for (const folder of index.foldersById.values()) {
    const id = String(folder.id);
    if (visited.has(id)) continue;
    visited.add(id);
    options.push({ folder, depth: 0 });
  }

  return options;
}

export function buildSidebarTree(folders, documents, pinnedIds, pinnedFolderIds) {
  const folderIndex = createFolderIndex(folders);
  const documentIndex = createDocumentIndex(documents, folderIndex.foldersById);

  const resolve = (ids, byId) =>
    (Array.isArray(ids) ? ids : [])
      .map((id) => byId.get(String(id)))
      .filter(Boolean);

  return {
    ...folderIndex,
    ...documentIndex,
    // Pins keep the order they were set in; ids the tree no longer contains
    // simply drop out.
    pinnedDocuments: resolve(pinnedIds, documentIndex.documentsById),
    pinnedFolders: resolve(pinnedFolderIds, folderIndex.foldersById),
    folderOptions: flattenFolderOptions(folderIndex),
    folderCount: folderIndex.foldersById.size,
    documentCount: (Array.isArray(documents) ? documents : []).filter(Boolean).length,
  };
}

/** Includes the folder itself so an active document's containing folder opens. */
export function getAncestorFolderIds(folderId, parentById) {
  if (folderId == null) return [];
  const ids = [];
  const seen = new Set();
  let cursor = String(folderId);

  while (cursor && parentById.has(cursor)) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    ids.push(cursor);
    const parentId = parentById.get(cursor);
    cursor = parentId == null ? null : String(parentId);
  }

  return ids;
}

export function getFolderOptions(folders) {
  return flattenFolderOptions(createFolderIndex(folders));
}

/** Returns a folder id plus all of its effective descendants, cycle-safe. */
export function getSubtreeIds(folders, folderId) {
  if (folderId == null) return new Set();
  const index = createFolderIndex(folders);
  const seen = new Set();
  const stack = [String(folderId)];

  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const children = index.childrenByFolder.get(id) ?? [];
    for (const child of children) stack.push(String(child.id));
  }

  return seen;
}

function FolderNode({
  folder,
  depth,
  treeData,
  expandedFolders,
  activeDocumentId,
  currentUserId,
  menuOpenKey,
  dropFolderId,
  draggingDocumentId,
  draggingFolderId,
  onToggleFolder,
  onOpenDocument,
  onOpenRowMenu,
  onDocumentDragStart,
  onDocumentDragEnd,
  onFolderDragStart,
  onFolderDragEnd,
}) {
  const id = String(folder.id);
  const name = folderDisplayName(folder);
  const expanded = expandedFolders.has(id);
  const dropTarget = dropFolderId === id;
  const dragging = draggingFolderId === id;
  // The same gate as the row menu's "Move to…": owner or administrator.
  const canDrag = folder.canManage !== false;
  const owned =
    currentUserId != null && String(folder.createdBy) === String(currentUserId);
  const soleAccess = folder.soleAccess === true;
  const restrictedLabel = soleAccess
    ? "Restricted folder — only you have access"
    : "Restricted folder";
  const childFolders = treeData.childrenByFolder.get(id) ?? [];
  const childDocuments = treeData.documentsByFolder.get(id) ?? [];
  const hasContents = childFolders.length > 0 || childDocuments.length > 0;
  const groupId = `sidebar-folder-children-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const indent = Math.min(depth, 6) * 14;
  const menuKey = `folder:${id}`;

  return (
    <li className="tree-item">
      <div
        className={`tree-row tree-folder${menuOpenKey === menuKey ? " is-menu-open" : ""}${
          owned ? " is-owned" : ""
        }${dropTarget ? " is-drop-target" : ""}${dragging ? " is-dragging" : ""}`}
        style={{ "--tree-indent": `${indent}px` }}
        data-create-folder-id={id}
        draggable={canDrag}
        onDragStart={(event) => {
          if (canDrag) onFolderDragStart(event, folder);
        }}
        onDragEnd={onFolderDragEnd}
      >
        <button
          type="button"
          className="tree-row-main"
          onClick={() => onToggleFolder(folder.id)}
          aria-expanded={expanded}
          aria-controls={hasContents ? groupId : undefined}
          title={name}
        >
          <span className="tree-chevron" aria-hidden="true">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <span className="tree-icon" aria-hidden="true">
            {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
          </span>
          <span className="tree-label">{name}</span>
          {owned ? (
            <span
              className="tree-owner-badge"
              title="You own this folder"
              aria-hidden="true"
            >
              You
            </span>
          ) : null}
          {folder.visibility === "restricted" ? (
            <span
              className={`tree-lock${soleAccess ? " is-sole-access" : ""}`}
              title={restrictedLabel}
              aria-label={restrictedLabel}
            >
              <Lock size={12} />
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="tree-row-more icon-btn sm"
          onClick={(event) => onOpenRowMenu(event, { kind: "folder", item: folder })}
          aria-label={`More actions for ${name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpenKey === menuKey}
          title="More actions"
        >
          <MoreHorizontal size={16} />
        </button>
      </div>

      {expanded && hasContents ? (
        <ul className="tree-list tree-children" id={groupId}>
          {childFolders.map((child) => (
            <FolderNode
              key={child.id}
              folder={child}
              depth={depth + 1}
              treeData={treeData}
              expandedFolders={expandedFolders}
              activeDocumentId={activeDocumentId}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              dropFolderId={dropFolderId}
              draggingDocumentId={draggingDocumentId}
              draggingFolderId={draggingFolderId}
              onToggleFolder={onToggleFolder}
              onOpenDocument={onOpenDocument}
              onOpenRowMenu={onOpenRowMenu}
              onDocumentDragStart={onDocumentDragStart}
              onDocumentDragEnd={onDocumentDragEnd}
              onFolderDragStart={onFolderDragStart}
              onFolderDragEnd={onFolderDragEnd}
            />
          ))}
          {childDocuments.map((document) => (
            <DocumentRow
              key={document.id}
              document={document}
              depth={depth + 1}
              activeDocumentId={activeDocumentId}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              draggingDocumentId={draggingDocumentId}
              onOpenDocument={onOpenDocument}
              onOpenRowMenu={onOpenRowMenu}
              onDocumentDragStart={onDocumentDragStart}
              onDocumentDragEnd={onDocumentDragEnd}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function DocumentRow({
  document,
  depth,
  activeDocumentId,
  currentUserId,
  menuOpenKey,
  draggingDocumentId,
  onOpenDocument,
  onOpenRowMenu,
  onDocumentDragStart,
  onDocumentDragEnd,
}) {
  const id = String(document.id);
  const title = documentDisplayTitle(document);
  const active = activeDocumentId != null && String(activeDocumentId) === id;
  const owned =
    currentUserId != null && String(document.createdBy) === String(currentUserId);
  const soleAccess = document.soleAccess === true;
  const restrictedLabel = soleAccess
    ? "Restricted document — only you have access"
    : "Restricted document";
  const dragging = draggingDocumentId === id;
  const indent = Math.min(depth, 6) * 14;
  const menuKey = `document:${id}`;

  return (
    <li className="tree-item">
      <div
        className={`tree-row tree-doc${active ? " is-active" : ""}${
          owned ? " is-owned" : ""
        }${menuOpenKey === menuKey ? " is-menu-open" : ""}${
          dragging ? " is-dragging" : ""
        }`}
        style={{ "--tree-indent": `${indent}px` }}
        data-document-id={id}
        data-parent-folder-id={document.folderId == null ? "" : String(document.folderId)}
        draggable={owned}
        onDragStart={(event) => {
          if (owned) onDocumentDragStart(event, document);
        }}
        onDragEnd={onDocumentDragEnd}
      >
        <button
          type="button"
          className="tree-row-main"
          onClick={() => onOpenDocument(document.id)}
          aria-current={active ? "page" : undefined}
          title={title}
        >
          <span className="tree-chevron-spacer" aria-hidden="true" />
          <span className="tree-icon" aria-hidden="true">
            <FileText size={16} />
          </span>
          <span className="tree-label">{title}</span>
          {owned ? (
            <span
              className="tree-owner-badge"
              title="You own this document"
              aria-hidden="true"
            >
              You
            </span>
          ) : null}
          {document.visibility === "restricted" ? (
            <span
              className={`tree-lock${soleAccess ? " is-sole-access" : ""}`}
              title={restrictedLabel}
              aria-label={restrictedLabel}
            >
              <Lock size={12} />
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="tree-row-more icon-btn sm"
          onClick={(event) => onOpenRowMenu(event, { kind: "document", item: document })}
          aria-label={`More actions for ${title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpenKey === menuKey}
          title="More actions"
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </li>
  );
}

/**
 * One row in the sidebar's Pinned section. A pinned folder toggles in the tree
 * rather than opening, and neither kind is dragged from here — the row in the
 * tree is still the drag source.
 */
function PinnedRow({
  item,
  kind,
  depth,
  currentUserId,
  menuOpenKey,
  expanded,
  active,
  hasContents,
  controlledById,
  dragging,
  onActivate,
  onOpenRowMenu,
}) {
  const id = String(item.id);
  const isFolder = kind === "folder";
  const label = isFolder ? folderDisplayName(item) : documentDisplayTitle(item);
  const owned = currentUserId != null && String(item.createdBy) === String(currentUserId);
  const menuKey = `${isFolder ? "folder" : "document"}:${id}`;
  const restricted = item.visibility === "restricted";
  const soleAccess = restricted && item.soleAccess === true;
  const restrictedLabel = `${
    isFolder ? "Restricted folder" : "Restricted document"
  }${soleAccess ? " — only you have access" : ""}`;
  const ownedLabel = isFolder ? "You own this folder" : "You own this document";
  const indent = Math.min(depth, 6) * 14;

  return (
    <li className="tree-item">
      <div
        className={`tree-row ${isFolder ? "tree-folder" : "tree-doc"}${
          active ? " is-active" : ""
        }${menuOpenKey === menuKey ? " is-menu-open" : ""}${owned ? " is-owned" : ""}${
          dragging ? " is-dragging" : ""
        }`}
        style={{ "--tree-indent": `${indent}px` }}
        // The row identity attributes let the sidebar resolve a right-click or
        // a file drop on this row the same way it resolves a tree row.
        data-document-id={isFolder ? undefined : id}
        data-parent-folder-id={
          isFolder ? undefined : item.folderId == null ? "" : String(item.folderId)
        }
        data-create-folder-id={isFolder ? id : undefined}
      >
        <button
          type="button"
          className="tree-row-main"
          onClick={onActivate}
          aria-current={active ? "page" : undefined}
          aria-expanded={isFolder ? expanded : undefined}
          aria-controls={isFolder && hasContents ? controlledById : undefined}
          title={label}
        >
          {isFolder ? (
            <span className="tree-chevron" aria-hidden="true">
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
          ) : (
            <span className="tree-chevron-spacer" aria-hidden="true" />
          )}
          <span className="tree-icon" aria-hidden="true">
            {isFolder ? (
              expanded ? (
                <FolderOpen size={16} />
              ) : (
                <Folder size={16} />
              )
            ) : (
              <FileText size={16} />
            )}
          </span>
          <span className="tree-label">{label}</span>
          {owned ? (
            <span className="tree-owner-badge" title={ownedLabel} aria-hidden="true">
              You
            </span>
          ) : null}
          {restricted ? (
            <span
              className={`tree-lock${soleAccess ? " is-sole-access" : ""}`}
              title={restrictedLabel}
              aria-label={restrictedLabel}
            >
              <Lock size={12} />
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="tree-row-more icon-btn sm"
          onClick={(event) =>
            onOpenRowMenu(event, { kind: isFolder ? "folder" : "document", item })
          }
          aria-label={`More actions for ${label}`}
          aria-haspopup="menu"
          aria-expanded={menuOpenKey === menuKey}
          title="More actions"
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </li>
  );
}

/**
 * A pinned folder and everything under it. The subtree shares the tree's
 * expansion state, so opening a folder here opens it there too.
 */
function PinnedFolderNode({
  folder,
  depth,
  treeData,
  expandedFolders,
  activeDocumentId,
  currentUserId,
  menuOpenKey,
  draggingDocumentId,
  draggingFolderId,
  onToggleFolder,
  onOpenDocument,
  onOpenRowMenu,
}) {
  const id = String(folder.id);
  const expanded = expandedFolders.has(id);
  const childFolders = treeData.childrenByFolder.get(id) ?? [];
  const childDocuments = treeData.documentsByFolder.get(id) ?? [];
  const hasContents = childFolders.length > 0 || childDocuments.length > 0;
  // Namespaced away from the tree's own group ids, which use the same folder.
  const groupId = `sidebar-pinned-children-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  return (
    <li className="tree-item">
      <PinnedRow
        item={folder}
        kind="folder"
        depth={depth}
        currentUserId={currentUserId}
        menuOpenKey={menuOpenKey}
        expanded={expanded}
        hasContents={hasContents}
        controlledById={groupId}
        dragging={draggingFolderId === id}
        onActivate={() => onToggleFolder(folder.id)}
        onOpenRowMenu={onOpenRowMenu}
      />
      {expanded && hasContents ? (
        <ul className="tree-list" id={groupId}>
          {childFolders.map((child) => (
            <PinnedFolderNode
              key={child.id}
              folder={child}
              depth={depth + 1}
              treeData={treeData}
              expandedFolders={expandedFolders}
              activeDocumentId={activeDocumentId}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              draggingDocumentId={draggingDocumentId}
              draggingFolderId={draggingFolderId}
              onToggleFolder={onToggleFolder}
              onOpenDocument={onOpenDocument}
              onOpenRowMenu={onOpenRowMenu}
            />
          ))}
          {childDocuments.map((document) => (
            <PinnedRow
              key={document.id}
              item={document}
              kind="document"
              depth={depth + 1}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              active={activeDocumentId != null && String(activeDocumentId) === String(document.id)}
              dragging={draggingDocumentId === String(document.id)}
              onActivate={() => onOpenDocument(document.id)}
              onOpenRowMenu={onOpenRowMenu}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * The sidebar's Pinned section: pinned folders with their contents, then the
 * pinned documents that sit outside them.
 */
export function PinnedList({
  treeData,
  pinnedFolders,
  pinnedDocuments,
  expandedFolders,
  activeDocumentId,
  currentUserId,
  menuOpenKey,
  draggingDocumentId,
  draggingFolderId,
  onToggleFolder,
  onOpenDocument,
  onOpenRowMenu,
}) {
  return (
    <ul className="tree-list sidebar-pinned-list" id="sidebar-pinned-list">
      {pinnedFolders.map((folder) => (
        <PinnedFolderNode
          key={folder.id}
          folder={folder}
          depth={0}
          treeData={treeData}
          expandedFolders={expandedFolders}
          activeDocumentId={activeDocumentId}
          currentUserId={currentUserId}
          menuOpenKey={menuOpenKey}
          draggingDocumentId={draggingDocumentId}
          draggingFolderId={draggingFolderId}
          onToggleFolder={onToggleFolder}
          onOpenDocument={onOpenDocument}
          onOpenRowMenu={onOpenRowMenu}
        />
      ))}
      {pinnedDocuments.map((document) => (
        <PinnedRow
          key={document.id}
          item={document}
          kind="document"
          depth={0}
          currentUserId={currentUserId}
          menuOpenKey={menuOpenKey}
          active={activeDocumentId != null && String(activeDocumentId) === String(document.id)}
          dragging={draggingDocumentId === String(document.id)}
          onActivate={() => onOpenDocument(document.id)}
          onOpenRowMenu={onOpenRowMenu}
        />
      ))}
    </ul>
  );
}

export default function DocumentTree({
  treeData,
  activeDocumentId,
  currentUserId,
  expandedFolders,
  menuOpenKey,
  dropFolderId,
  draggingDocumentId,
  draggingFolderId,
  onToggleFolder,
  onOpenDocument,
  onOpenRowMenu,
  onDocumentDragStart,
  onDocumentDragEnd,
  onFolderDragStart,
  onFolderDragEnd,
  onRequestCreateDocument,
}) {
  const emptyTree = treeData.folderCount === 0 && treeData.documentCount === 0;

  return (
    <div className="sidebar-tree">
      {treeData.rootFolders.length > 0 ? (
        <ul className="tree-list">
          {treeData.rootFolders.map((folder) => (
            <FolderNode
              key={folder.id}
              folder={folder}
              depth={0}
              treeData={treeData}
              expandedFolders={expandedFolders}
              activeDocumentId={activeDocumentId}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              dropFolderId={dropFolderId}
              draggingDocumentId={draggingDocumentId}
              draggingFolderId={draggingFolderId}
              onToggleFolder={onToggleFolder}
              onOpenDocument={onOpenDocument}
              onOpenRowMenu={onOpenRowMenu}
              onDocumentDragStart={onDocumentDragStart}
              onDocumentDragEnd={onDocumentDragEnd}
              onFolderDragStart={onFolderDragStart}
              onFolderDragEnd={onFolderDragEnd}
            />
          ))}
        </ul>
      ) : null}

      {treeData.rootDocuments.length > 0 ? (
        <ul className="tree-list tree-root-documents">
          {treeData.rootDocuments.map((document) => (
            <DocumentRow
              key={document.id}
              document={document}
              depth={0}
              activeDocumentId={activeDocumentId}
              currentUserId={currentUserId}
              menuOpenKey={menuOpenKey}
              draggingDocumentId={draggingDocumentId}
              onOpenDocument={onOpenDocument}
              onOpenRowMenu={onOpenRowMenu}
              onDocumentDragStart={onDocumentDragStart}
              onDocumentDragEnd={onDocumentDragEnd}
            />
          ))}
        </ul>
      ) : null}

      {treeData.documentCount === 0 ? (
        <div className={`sidebar-empty${emptyTree ? "" : " sidebar-empty-inline"}`}>
          <p className="sidebar-empty-title">No documents yet</p>
          <p className="sidebar-empty-copy">
            {emptyTree
              ? "Create a document to start writing together."
              : "This workspace has folders but no documents in them yet."}
          </p>
          <button type="button" className="btn secondary sm" onClick={onRequestCreateDocument}>
            Create a document
          </button>
        </div>
      ) : null}
    </div>
  );
}
