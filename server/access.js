import { getDb } from "./db.js";

export const VISIBILITY_WORKSPACE = "workspace";
export const VISIBILITY_RESTRICTED = "restricted";
export const VISIBILITY_INHERIT = "inherit";

const FOLDER_VISIBILITIES = new Set([VISIBILITY_WORKSPACE, VISIBILITY_RESTRICTED]);
const DOCUMENT_VISIBILITIES = new Set([
  VISIBILITY_WORKSPACE,
  VISIBILITY_RESTRICTED,
  VISIBILITY_INHERIT,
]);

export function normalizeFolderVisibility(value, fallback = VISIBILITY_WORKSPACE) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string" || !FOLDER_VISIBILITIES.has(value)) return null;
  return value;
}

export function normalizeDocumentVisibility(value, fallback = VISIBILITY_INHERIT) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string" || !DOCUMENT_VISIBILITIES.has(value)) return null;
  return value;
}

export function canManageFolder(row, user) {
  if (!row || !user) return false;
  return Boolean(user.isAdmin || user.is_admin || row.created_by === user.id);
}

export function canManageDocument(row, user) {
  if (!row || !user) return false;
  return Boolean(user.isAdmin || user.is_admin || row.created_by === user.id);
}

/**
 * Builds a per-request index of folder grants so nested permissions can be
 * resolved consistently across the tree, REST routes and collaboration.
 */
export function createAccessContext(user = null) {
  const db = getDb();
  const userRows = db
    .prepare(
      `SELECT id, username, color, is_admin, is_disabled, created_at
       FROM users
       ORDER BY created_at ASC, username COLLATE NOCASE ASC`,
    )
    .all();
  const usersById = new Map(userRows.map((row) => [row.id, row]));
  const allUserIds = new Set(userRows.map((row) => row.id));
  const adminIds = new Set(
    userRows.filter((row) => row.is_admin).map((row) => row.id),
  );

  const folderRows = db
    .prepare(
      `SELECT id, name, parent_id, created_by, visibility, created_at
       FROM folders`,
    )
    .all();
  const folderById = new Map(folderRows.map((row) => [row.id, row]));

  const folderGrants = new Map();
  for (const grant of db
    .prepare("SELECT folder_id, user_id FROM folder_access")
    .all()) {
    let set = folderGrants.get(grant.folder_id);
    if (!set) {
      set = new Set();
      folderGrants.set(grant.folder_id, set);
    }
    set.add(grant.user_id);
  }

  const documentGrants = new Map();
  for (const grant of db
    .prepare("SELECT document_id, user_id FROM document_access")
    .all()) {
    let set = documentGrants.get(grant.document_id);
    if (!set) {
      set = new Set();
      documentGrants.set(grant.document_id, set);
    }
    set.add(grant.user_id);
  }

  const allowedCache = new Map();
  const folderChecks = new Map();
  const allowedVisiting = new Set();
  const checkVisiting = new Set();

  function rawFolderAllowed(folderId) {
    if (!folderId) return allUserIds;
    if (allowedCache.has(folderId)) return allowedCache.get(folderId);
    if (allowedVisiting.has(folderId)) return new Set();

    const row = folderById.get(folderId);
    if (!row) return new Set();
    if (row.parent_id && !folderById.has(row.parent_id)) {
      // Malformed trees are treated as empty rather than granting access.
      const empty = new Set();
      allowedCache.set(folderId, empty);
      return empty;
    }

    allowedVisiting.add(folderId);
    const parentAllowed = row.parent_id
      ? rawFolderAllowed(row.parent_id)
      : allUserIds;
    const allowed =
      row.visibility === VISIBILITY_RESTRICTED
        ? new Set(
            [...parentAllowed].filter((userId) =>
              folderGrants.get(folderId)?.has(userId),
            ),
          )
        : new Set(parentAllowed);

    // Owners and admins keep access to folders they can manage. Documents
    // still have to pass the folder gate before their own permissions apply.
    allowed.add(row.created_by);
    for (const adminId of adminIds) allowed.add(adminId);

    allowedVisiting.delete(folderId);
    allowedCache.set(folderId, allowed);
    return allowed;
  }

  function canAccessFolder(folderId, actor = user) {
    if (!actor || !folderId) return false;
    if (actor.isAdmin || actor.is_admin) return true;
    const row = folderById.get(folderId);
    if (!row) return false;

    const cacheKey = `${folderId}:${actor.id}`;
    if (folderChecks.has(cacheKey)) return folderChecks.get(cacheKey);
    if (checkVisiting.has(cacheKey)) return false;

    checkVisiting.add(cacheKey);
    let allowed = true;
    if (row.parent_id) allowed = canAccessFolder(row.parent_id, actor);
    if (allowed) allowed = rawFolderAllowed(folderId).has(actor.id);
    checkVisiting.delete(cacheKey);
    folderChecks.set(cacheKey, allowed);
    return allowed;
  }

  function canAccessDocument(row, actor = user) {
    if (!row || !actor) return false;
    if (row.folder_id && !canAccessFolder(row.folder_id, actor)) return false;
    if (actor.isAdmin || actor.is_admin || row.created_by === actor.id) return true;
    if (
      row.visibility === VISIBILITY_INHERIT ||
      row.visibility === VISIBILITY_WORKSPACE ||
      row.visibility === undefined ||
      row.visibility === null
    ) {
      return true;
    }
    return Boolean(documentGrants.get(row.id)?.has(actor.id));
  }

  function activeUsers() {
    return userRows.filter((row) => !row.is_disabled);
  }

  function usersWithFolderAccess(folderId) {
    if (!folderId) return activeUsers();
    return activeUsers().filter((row) => canAccessFolder(folderId, row));
  }

  function eligibleUsersForDocument(row) {
    if (!row?.folder_id) return activeUsers();
    return usersWithFolderAccess(row.folder_id);
  }

  return {
    allUserIds,
    usersById,
    folderById,
    folderGrants,
    documentGrants,
    rawFolderAllowed,
    canAccessFolder,
    canAccessDocument,
    activeUsers,
    usersWithFolderAccess,
    eligibleUsersForDocument,
  };
}
