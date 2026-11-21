import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  root: path.resolve(__dirname),
  publicDir: false,
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: Number(process.env.IMP_WEB_PORT ?? 28600),
    // Root is src/web; allow `?raw` imports from the repo (docs/user-guide.md).
    fs: { allow: [path.resolve(__dirname, "../..")] },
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
