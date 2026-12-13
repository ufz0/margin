import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

// Optional .env support for `npm run dev` / `npm start`. Existing environment
// variables win, which keeps test overrides and shell usage predictable.
const envPath = path.join(ROOT_DIR, ".env");
if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    console.warn(`[config] Could not read .env: ${error.message}`);
  }
}

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, ".data"));
export const DOCS_DIR = path.join(DATA_DIR, "docs");
export const IMAGES_DIR = path.join(DATA_DIR, "images");
export const AVATARS_DIR = path.join(DATA_DIR, "avatars");
export const DB_PATH = path.join(DATA_DIR, "margin.db");
export const DIST_DIR = path.join(ROOT_DIR, "dist");

const parsedPort = Number.parseInt(process.env.PORT ?? "", 10);
export const PORT = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 3005;
export const HOST = process.env.HOST || "0.0.0.0";
export const NODE_ENV = process.env.NODE_ENV || "development";
export const IS_PRODUCTION = NODE_ENV === "production";
export const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";
export const TRUST_PROXY = process.env.TRUST_PROXY === "true";

export function ensureDataDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
}
