import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react(), {
    name: "vertoria-local-dev-origin-guard",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api/")) return next();
        const origin = request.headers.origin;
        const fetchSite = request.headers["sec-fetch-site"];
        if ((origin && origin !== "http://127.0.0.1:5173") || (!origin && fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")) {
          response.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          response.end(JSON.stringify({ error: { code: "ORIGIN_NOT_ALLOWED", message: "Request origin is not allowed" } }));
          return;
        }
        next();
      });
    },
  }],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    cors: { origin: "http://127.0.0.1:5173" },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4780",
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyRequest) => proxyRequest.setHeader("origin", "http://127.0.0.1:5173"));
        },
      },
      "/health": { target: "http://127.0.0.1:4780", changeOrigin: true },
    },
  },
  build: {
    // Keep content-hashed chunks from the previous build available to tabs
    // that still hold an older entry module and may request them lazily.
    emptyOutDir: false,
    rolldownOptions: {
      input: {
        app: resolve(webRoot, "index.html"),
        rescueDraft: resolve(webRoot, "rescate-borrador.html"),
      },
    },
  },
  test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"] },
});
