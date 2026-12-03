import { getDb } from "./db.js";

export const VISIBILITY_WORKSPACE = "workspace";
export const VISIBILITY_RESTRICTED = "restricted";

const VISIBILITIES = new Set([VISIBILITY_WORKSPACE, VISIBILITY_RESTRICTED]);

export function normalizeVisibility(value, fallback = VISIBILITY_WORKSPACE) {
  if (value === undefined) return fallback;
  if (value === null) return fallback;
  if (typeof value !== "string" || !VISIBILITIES.has(value)) return null;
  return value;
}

/**
 * Owners and workspace administrators can manage a document's access and
 * delete it. Its visibility controls who can open it.
 */
export function canManageDocument(row, user) {
  if (!row || !user) return false;
  return Boolean(user.isAdmin || row.created_by === user.id);
}

export function canAccessDocument(row, user, db = getDb()) {
  if (!row || !user) return false;
  if (user.isAdmin || row.created_by === user.id) return true;
  if ((row.visibility ?? VISIBILITY_WORKSPACE) === VISIBILITY_WORKSPACE) return true;

  const grant = db
    .prepare("SELECT 1 AS found FROM document_access WHERE document_id = ? AND user_id = ?")
    .get(row.id, user.id);
  return Boolean(grant);
}
