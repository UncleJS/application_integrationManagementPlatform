// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// The container serves the BUILT UI (vite build -> src/web/dist) from the API
// process; see src/api/server.ts. The dev server below is an optional local
// aid only: it binds to 127.0.0.1 and may read nothing but the UI sources,
// the user guide it imports and node_modules.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  root: path.resolve(__dirname),
  publicDir: false,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: Number(process.env.IMP_WEB_PORT ?? 28600),
    // Root is src/web; the only file outside it the UI imports is the user
    // guide (`?raw`). Never the repo root: /@fs/ would expose all source.
    fs: {
      strict: true,
      allow: [
        path.resolve(__dirname),
        path.resolve(__dirname, "../../docs/user-guide.md"),
        path.resolve(__dirname, "../../node_modules"),
      ],
    },
    proxy: {
      // Trailing slash is important — bare "/api" would also match "/api.ts"
      // (the bundled module) and hand it off to the API server.
      "^/api/": { target: `http://localhost:${process.env.IMP_API_PORT ?? 28601}`, changeOrigin: true, cookieDomainRewrite: "" },
      "/docs": { target: `http://localhost:${process.env.IMP_API_PORT ?? 28601}`, changeOrigin: true },
      "/openapi.json": { target: `http://localhost:${process.env.IMP_API_PORT ?? 28601}`, changeOrigin: true },
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
  resolve: { alias: { "@web": path.resolve(__dirname) } },
});
