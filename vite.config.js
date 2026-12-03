import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // Accept requests from tunnels, LAN hostnames and containers without
    // maintaining an allow-list. This is a local development server.
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://localhost:3005",
        changeOrigin: false,
      },
      "/collab": {
        target: "ws://localhost:3005",
        ws: true,
      },
    },
  },
  preview: {
    allowedHosts: true,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
