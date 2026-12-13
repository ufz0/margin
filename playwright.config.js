import { defineConfig, devices } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Every run gets a fresh data directory, so the suite never touches the real
// .data and never inherits documents, folders or accounts from earlier runs
// (the same pattern tests/api.test.js uses). When an already-running dev
// server is reused, it keeps whatever data directory it was started with.
const E2E_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "margin-e2e-"));

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:5173",
    reuseExistingServer: true,
    env: { DATA_DIR: E2E_DATA_DIR },
    timeout: 90_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
