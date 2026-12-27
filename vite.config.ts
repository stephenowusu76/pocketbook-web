import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { build, defineConfig, type Plugin, type ResolvedConfig } from "vite";

/**
 * The app's own Content-Security-Policy, added to index.html in builds (Vite's dev server needs
 * inline scripts and a websocket, so dev runs without it).
 * - connect-src 'self': the app fetches only its own files (samples, PDF.js data).
 * - 'wasm-unsafe-eval': PDF.js's image decoders are WebAssembly. No JavaScript eval is allowed.
 */
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-src 'self'",
  "manifest-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "pocketbook-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: APP_CSP }, injectTo: "head-prepend" },
    ],
  };
}

/**
 * Builds src/sw.ts into dist/sw.js after the app, with the list of every file in dist to cache
 * at install and a version derived from their contents (so any change installs a new worker).
 */
function serviceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "pocketbook-sw",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      const outDir = resolve(config.root, config.build.outDir);
      const files = walk(outDir)
        .map((file) => relative(outDir, file).split("\\").join("/"))
        .filter((path) => !path.endsWith(".map") && path !== "sw.js" && !path.endsWith(".DS_Store"))
        .sort();

      const hash = createHash("sha256");
      for (const path of files) hash.update(path).update(readFileSync(join(outDir, path)));
      const version = hash.digest("hex").slice(0, 12);

      await build({
        configFile: false,
        root: config.root,
        logLevel: "warn",
        define: {
          __PB_PRECACHE__: JSON.stringify(files),
          __PB_VERSION__: JSON.stringify(version),
        },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          lib: { entry: resolve(config.root, "src/sw.ts"), formats: ["iife"], name: "pocketbookServiceWorker", fileName: () => "sw.js" },
        },
      });
      config.logger.info(`sw.js: version ${version}, ${files.length} files to cache`);
    },
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

export default defineConfig({
  // Relative URLs, so the app works wherever it's hosted (a domain root or a sub-path).
  base: "./",
  plugins: [contentSecurityPolicy(), serviceWorker()],
  server: {
    // Dev registers the worker from /src/sw.ts; this lets it control the whole site.
    headers: { "Service-Worker-Allowed": "/" },
  },
  // JSX for Preact, compiled by Vite's own transformer (no plugin or Babel needed).
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: {
    target: "es2022",
    sourcemap: true,
    rollupOptions: {
      // The app, and the device checks page (phase 0) it links to from Settings.
      input: { index: resolve(import.meta.dirname, "index.html"), checks: resolve(import.meta.dirname, "checks.html") },
    },
  },
});
