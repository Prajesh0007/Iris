import react from "@vitejs/plugin-react";
import path from "path";
import { ServerResponse } from "node:http";
import { defineConfig } from "vite";

export default defineConfig(() => {
  return {
    root: __dirname,
    plugins: [react()],
    build: {
      outDir: path.resolve(__dirname, "dist"),
      emptyOutDir: true,
      // Keep bundled fonts as same-origin files so the production CSP can
      // reject data: font sources without blocking our own typography.
      assetsInlineLimit: 0,
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "."),
      },
    },
    server: {
      strictPort: true,
      hmr: process.env.DISABLE_HMR !== "true",
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === "true" ? null : {},
      proxy: {
        "/api": {
          target: process.env.BACKEND_URL || "http://127.0.0.1:3001",
          changeOrigin: true,
          configure(proxy) {
            proxy.on("error", (_error, _request, response) => {
              if (response instanceof ServerResponse && !response.headersSent) {
                response.writeHead(502, {
                  "Content-Type": "application/json",
                  "Cache-Control": "no-store",
                });
                response.end(
                  JSON.stringify({
                    error:
                      "The local Iris API is unreachable. Start the backend on port 3001 or set BACKEND_URL.",
                  }),
                );
              }
            });
            proxy.on("proxyReq", (out, req) =>
              out.setHeader(
                "X-Forwarded-For",
                req.socket.remoteAddress || "127.0.0.1",
              ),
            );
          },
        },
      },
    },
  };
});
