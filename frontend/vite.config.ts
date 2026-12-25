import react from "@vitejs/plugin-react";
import path from "path";
import { readdirSync, readFileSync } from "node:fs";
import { ServerResponse } from "node:http";
import { defineConfig, type Connect, type Plugin } from "vite";

/** The Python runtime and the C compiler are served as plain files beside the code runner, never bundled into the app. */
function runner(): Plugin {
  const files = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json", ...readdirSync(path.resolve(__dirname, "node_modules/@yowasp/clang/gen")).map((name) => "clang/" + name)];
  const read = (name: string) => readFileSync(path.resolve(__dirname, "node_modules", name.startsWith("clang/") ? name.replace("clang", "@yowasp/clang/gen") : "pyodide/" + name));
  const types: Record<string, string> = { mjs: "text/javascript", js: "text/javascript", wasm: "application/wasm", json: "application/json" };
  const serve: Connect.NextHandleFunction = (request, response, next) => {
    const name = request.url?.split("?")[0].match(/^\/runner\/((?:clang\/)?[\w.-]+)$/)?.[1];
    if (!name) return next();
    // The frame has no origin, so it needs permission to load its own files.
    response.setHeader("Access-Control-Allow-Origin", "*");
    if (!files.includes(name)) return next();
    response.setHeader("Content-Type", types[name.split(".").at(-1)!] ?? "application/octet-stream");
    response.end(read(name));
  };
  return {
    name: "iris-runner",
    configureServer: (server) => { server.middlewares.use(serve); },
    configurePreviewServer(server) {
      // The same header rules as the deployment, so a local preview behaves like the real site.
      const { headers } = JSON.parse(readFileSync(path.resolve(__dirname, "../vercel.json"), "utf8")).services.frontend;
      server.middlewares.use((request, response, next) => {
        for (const rule of headers)
          if (new RegExp("^" + rule.source + "$").test(request.url!.split("?")[0]))
            for (const { key, value } of rule.headers) response.setHeader(key, value);
        next();
      });
    },
    generateBundle() {
      for (const name of files) this.emitFile({ type: "asset", fileName: "runner/" + name, source: read(name) });
    },
  };
}

export default defineConfig(() => {
  return {
    root: __dirname,
    // Every element goes through src/jsx, which puts Iris's texts in the chosen language.
    plugins: [react({ jsxImportSource: "iris-jsx" }), runner()],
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
        "iris-jsx": path.resolve(__dirname, "src/jsx"),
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
