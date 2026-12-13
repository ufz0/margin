import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { AVATARS_DIR, ensureDataDirs } from "./config.js";
import { HttpError } from "./errors.js";
import { IMAGE_TYPES, detectImage } from "./imageTypes.js";

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const AVATAR_FILE_PATTERN = /^([A-Za-z0-9_-]{1,64})\.(png|jpg|gif|webp)$/i;

// One file per account: `<userId>.<extension>`. The index mirrors the directory
// so serializing a user never has to touch the disk; it is loaded once at boot
// and kept current by the upload and removal paths below.
const avatarIndex = new Set();

function avatarPath(userId, extension) {
  return path.join(AVATARS_DIR, `${userId}.${extension}`);
}

/** Reads the avatars directory once at boot so `hasAvatar` needs no syscalls. */
export function initAvatarIndex() {
  avatarIndex.clear();
  let entries = [];
  try {
    entries = fs.readdirSync(AVATARS_DIR);
  } catch {
    // The directory appears on the first upload or via ensureDataDirs.
    return;
  }
  for (const name of entries) {
    const match = AVATAR_FILE_PATTERN.exec(name);
    if (match) avatarIndex.add(match[1]);
  }
}

export function hasAvatar(userId) {
  return avatarIndex.has(userId);
}

export async function saveAvatar(userId, buffer) {
  if (!USER_ID_PATTERN.test(userId)) {
    throw new HttpError(400, "Invalid user.");
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new HttpError(400, "Choose a picture to upload.");
  }
  if (buffer.length > MAX_AVATAR_BYTES) {
    throw new HttpError(413, "Profile pictures must be 5 MB or smaller.");
  }
  const type = detectImage(buffer);
  if (!type) {
    throw new HttpError(415, "Upload a PNG, JPEG, GIF, or WebP image.");
  }

  ensureDataDirs();
  await fsp.mkdir(AVATARS_DIR, { recursive: true });
  await removeAvatarFiles(userId);
  await fsp.writeFile(avatarPath(userId, type.extension), buffer);
  avatarIndex.add(userId);
  return type;
}

/** Removes every picture file of an account and forgets it in the index. */
export async function removeAvatarFiles(userId) {
  if (!USER_ID_PATTERN.test(userId)) return;
  let entries = [];
  try {
    entries = await fsp.readdir(AVATARS_DIR);
  } catch {
    avatarIndex.delete(userId);
    return;
  }
  await Promise.all(
    entries
      .filter((name) => AVATAR_FILE_PATTERN.test(name) && name.split(".")[0] === userId)
      .map((name) => fsp.rm(path.join(AVATARS_DIR, name), { force: true })),
  );
  avatarIndex.delete(userId);
}

export async function readAvatar(userId) {
  if (!USER_ID_PATTERN.test(userId)) return null;
  let entries = [];
  try {
    entries = await fsp.readdir(AVATARS_DIR);
  } catch {
    return null;
  }
  for (const name of entries) {
    const match = AVATAR_FILE_PATTERN.exec(name);
    if (!match || match[1] !== userId) continue;
    const type = IMAGE_TYPES[match[2].toLowerCase()];
    if (!type) return null;
    return { filePath: avatarPath(userId, type.extension), contentType: type.contentType };
  }
  return null;
}