import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { DOC_PAGES, llmsFull, llmsIndex } from "./src/lib/docs-index";
import { accessChecker, accessMiddleware, readAccessConfig } from "./access-gate";

const root = path.resolve(__dirname, "../..");

/**
 * The build rewrites the entry script tag and drops blocking="render". Without it the browser paints a blank
 * frame before the app runs; with it, a reload paints the finished screen first (src/lib/boot.ts).
 */
const renderBlockingEntry: Plugin = {
  name: "render-blocking-entry",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(html) {
      const entry = /<script type="module" crossorigin src="([^"]+)"><\/script>/g;
      const found = html.match(entry)?.length ?? 0;
      if (found !== 1) throw new Error("render-blocking-entry: expected one entry script, found " + found);
      return html.replace(entry, '<script type="module" crossorigin src="$1" blocking="render"></script>');
    },
  },
};

/**
 * The developer docs as plain files, for agents and for anyone who wants them outside the app: each page at its repo
 * path (/docs/cloudflare.md), an index at /llms.txt and every page in one file at /llms-full.txt. Only listed pages are
 * served, read fresh from the checkout on each request, on the dev server and the built app alike.
 */
const docsFiles: Plugin = {
  name: "docs-files",
  configureServer(server) { server.middlewares.use(serveDocs); },
  configurePreviewServer(server) { server.middlewares.use(serveDocs); },
};
function serveDocs(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = (req.url ?? "").split("?")[0]!;
  const read = (p: string) => readFileSync(path.join(root, p), "utf8");
  const page = DOC_PAGES.find(p => "/" + p.path === url);
  const body = url === "/llms.txt" ? llmsIndex() : url === "/llms-full.txt" ? llmsFull(read) : page ? read(page.path) : null;
  if (body === null || (req.method !== "GET" && req.method !== "HEAD")) return next();
  res.setHeader("content-type", (url.endsWith(".md") ? "text/markdown" : "text/plain") + "; charset=utf-8");
  res.setHeader("cache-control", "no-cache");
  res.end(req.method === "HEAD" ? undefined : body);
}

export default defineConfig(({ mode }) => {
  const dataDir = process.env.BATAVIA_DATA ?? root;
  // Opened from outside this Mac (app.<domain> through the Tunnel), every request needs a valid Cloudflare Access token.
  // First in line, before the proxy that adds the owner token (access-gate.ts).
  const access = readAccessConfig(dataDir);
  const gate = accessMiddleware(accessChecker(access));
  const accessGate: Plugin = {
    name: "access-gate",
    configureServer(server) { server.middlewares.use(gate); },
    configurePreviewServer(server) { server.middlewares.use(gate); },
  };
  // The human token stays on the server. The proxy adds it, so browser code never holds it.
  // The live checkout (~/batavia-live) holds only code, so the login service points at the data checkout's .env.
  const env = loadEnv(mode, dataDir, "");
  const proxy = {
    "/api/ui": {
      target: "http://127.0.0.1:" + (env.API_PORT || "5290"),
      headers: { "x-human-token": env.HUMAN_TOKEN ?? "" },
      // When the API goes away mid-response (a restart, a deploy), end the browser's side too. Only an unfinished response:
      // a normal one is complete by then and must not be cut. Otherwise the proxy keeps
      // a live-update stream open forever and the page never reconnects.
      configure: (proxy: { on: (event: "proxyRes", fn: (upstream: IncomingMessage, req: IncomingMessage, res: ServerResponse) => void) => void }) => {
        proxy.on("proxyRes", (upstream, _req, res) => upstream.on("close", () => { if (!upstream.complete) res.destroy(); }));
      },
    },
  };
  return {
    plugins: [accessGate, react(), renderBlockingEntry, docsFiles],
    build: {
      // The two Latin font files (77 KB) go inside the stylesheet: Chrome loads data: fonts synchronously, so the first
      // paint already uses Inter and Geist and a reload can reveal in its first frame. Other subsets stay separate files.
      assetsInlineLimit: (file: string) => /(inter|geist)-latin-wght-normal\.woff2$/.test(file) || undefined,
    },
    envDir: root,
    envPrefix: "VITE_",
    resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
    // Development, from any branch. 5190 is the built app the login service keeps running (scripts/services.mjs).
    // Only the app's own code and its dependencies can be served: never .stalwart/ (mail) or data/ (the store, keys). And no
    // CORS, so another page on localhost can't read what the server does serve; the app only ever calls its own origin.
    server: { port: 5380, strictPort: true, host: "127.0.0.1", proxy, cors: false,
      fs: { allow: [__dirname, path.resolve(root, "packages"), path.resolve(root, "node_modules")], deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**"] } },
    // Vite refuses unknown hostnames; the Access hostname is the one other name the built app answers to.
    preview: { port: 5190, strictPort: true, host: "127.0.0.1", proxy, cors: false, allowedHosts: access ? [access.hostname] : [] },
  };
});
