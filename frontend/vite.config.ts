import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import fs from "fs";
import path from "path";
import { masterCache } from "../scripts/master-cache.mjs";

// CSP injected only on production build. Vite dev server uses inline scripts +
// eval for HMR, both of which would be blocked by 'self' policies.
//
// Source of truth for the policy string: CSP_PROD below (the string actually shipped).
// scripts/csp-policy.json mirrors it, guarded by frontend/src/cspAgreement.test.ts.
//
// A new external host goes in img-src for images and tiles, connect-src for
// anything fetched, and in csp-policy.json's cspAllowlist. Check it with
// `npm run build && npx vite preview`: a missing host is a "Refused to ..."
// console error there and in production, never in `npm run dev`.
export const CSP_PROD = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.cloudfront.net https://*.s3.ap-southeast-2.amazonaws.com https://tile.openstreetmap.org https://a.tile.openstreetmap.org https://b.tile.openstreetmap.org https://c.tile.openstreetmap.org https://a.tile-cyclosm.openstreetmap.fr https://b.tile-cyclosm.openstreetmap.fr https://c.tile-cyclosm.openstreetmap.fr https://a.tile.opentopomap.org https://b.tile.opentopomap.org https://c.tile.opentopomap.org https://protomaps.github.io https://maps.six.nsw.gov.au https://elevation.fsdf.org.au https://s3.amazonaws.com",
  "font-src 'self' data:",
  "media-src 'self' blob: https://*.cloudfront.net https://*.s3.ap-southeast-2.amazonaws.com",
  "connect-src 'self' https://api.logjam.earth https://cognito-idp.ap-southeast-2.amazonaws.com https://*.auth.ap-southeast-2.amazoncognito.com https://*.cloudfront.net https://*.s3.ap-southeast-2.amazonaws.com https://tile.openstreetmap.org https://a.tile.openstreetmap.org https://b.tile.openstreetmap.org https://c.tile.openstreetmap.org https://a.tile-cyclosm.openstreetmap.fr https://b.tile-cyclosm.openstreetmap.fr https://c.tile-cyclosm.openstreetmap.fr https://a.tile.opentopomap.org https://b.tile.opentopomap.org https://c.tile.opentopomap.org https://protomaps.github.io https://maps.six.nsw.gov.au https://portal.spatial.nsw.gov.au https://elevation.fsdf.org.au https://nominatim.openstreetmap.org https://api.open-meteo.com https://archive-api.open-meteo.com https://s3.amazonaws.com",
  "worker-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

function cspMetaPlugin(): Plugin {
  return {
    name: "csp-meta",
    // `--mode e2e` is the build the Playwright job serves (playwright.config.ts):
    // it talks to an API on http://localhost:8080, which the policy's
    // connect-src does not list. The deploy builds in the default mode.
    apply: (_config, { command, mode }) =>
      command === "build" && mode !== "e2e",
    transformIndexHtml(html) {
      const metaTags = [
        `<meta http-equiv="Content-Security-Policy" content="${CSP_PROD}">`,
        `<meta name="referrer" content="strict-origin-when-cross-origin">`,
      ].join("\n    ");
      return html.replace("<head>", `<head>\n    ${metaTags}`);
    },
  };
}

// maplibre-gl 6's worker imports "./maplibre-gl-shared.mjs" by name, so the two
// files must sit side by side under their original names. deploy-frontend.yml
// serves every asset `immutable` and keeps old releases' files, so the pair goes
// in a directory named by a hash of both files: a fixed path would let a browser
// or CloudFront pair one release's worker with another's cached shared chunk.
// Test: src/maplibreWorkerPlugin.test.ts.
const MAPLIBRE_WORKER_URL_MODULE = "virtual:maplibre-worker-url";
const MAPLIBRE_WORKER_FILES = [
  "maplibre-gl-worker.mjs",
  "maplibre-gl-shared.mjs",
] as const;

export function maplibreWorkerPlugin(
  distDir = path.resolve(import.meta.dirname, "node_modules/maplibre-gl/dist"),
): Plugin {
  let base = "/";
  let isBuild = false;
  const read = () =>
    MAPLIBRE_WORKER_FILES.map(
      (name) => [name, fs.readFileSync(path.join(distDir, name))] as const,
    );
  const hashedDir = (files: ReturnType<typeof read>) => {
    const hash = createHash("sha256");
    for (const [name, source] of files) hash.update(name).update(source);
    return `assets/maplibre-${hash.digest("hex").slice(0, 10)}`;
  };
  return {
    name: "maplibre-worker",
    configResolved(config) {
      base = config.base;
      isBuild = config.command === "build";
    },
    resolveId(id) {
      if (id === MAPLIBRE_WORKER_URL_MODULE) return `\0${id}`;
    },
    load(id) {
      if (id !== `\0${MAPLIBRE_WORKER_URL_MODULE}`) return;
      // Dev serves node_modules as-is, so the worker finds its sibling there.
      const url = isBuild
        ? `${base}${hashedDir(read())}/${MAPLIBRE_WORKER_FILES[0]}`
        : `/node_modules/maplibre-gl/dist/${MAPLIBRE_WORKER_FILES[0]}`;
      return `export default ${JSON.stringify(url)};`;
    },
    generateBundle() {
      const files = read();
      const dir = hashedDir(files);
      for (const [name, source] of files) {
        this.emitFile({ type: "asset", fileName: `${dir}/${name}`, source });
      }
    },
  };
}

// browser-check.js in public/ would be served `immutable` under a fixed name
// (deploy-frontend.yml), so a later edit would never reach a cached browser.
// It stays a classic script, outside the bundle, so an engine too old to
// parse the bundle still runs it (ADR 0042); the build names it by its hash.
// Test: src/browserCheck.test.ts.
export function browserCheckPlugin(
  file = path.resolve(import.meta.dirname, "browser-check.js"),
): Plugin {
  const fileName = () => {
    const hash = createHash("sha256").update(fs.readFileSync(file));
    return `assets/browser-check-${hash.digest("hex").slice(0, 10)}.js`;
  };
  return {
    name: "browser-check",
    apply: "build",
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        html.replace('src="/browser-check.js"', `src="/${fileName()}"`),
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: fileName(),
        source: fs.readFileSync(file),
      });
    },
  };
}

/**
 * The pages a build bundles. `--mode bench` adds the GeoPDF timing page
 * (geopdf-bench.html, src/geoPdf/bench.ts), so it can be timed from a built
 * bundle; every other build, the deploy's included, has index.html alone.
 * Guard: src/viteBuildInputs.test.ts.
 */
export function buildInputs(mode: string): Record<string, string> {
  const page = (name: string) => path.resolve(import.meta.dirname, name);
  return mode === "bench"
    ? { main: page("index.html"), bench: page("geopdf-bench.html") }
    : { main: page("index.html") };
}

/** /master/* on the dev and preview servers, from the prod CDN through a cache
 *  on disk (scripts/master-cache.mjs). */
function masterCachePlugin(): Plugin {
  const serve = masterCache();
  const use = (server: Pick<ViteDevServer, "middlewares">) => {
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith("/master/")) void serve(req, res);
      else next();
    });
  };
  return {
    name: "logjam-master-cache",
    configureServer: use,
    configurePreviewServer: use,
  };
}

export default defineConfig(({ mode, command }) => {
  // DEV_MASTER_URL (frontend/.env) points the /master proxy at MiniStack's
  // topo bucket, so dev maps read local archives. Unset, they come from the prod
  // CDN (a fresh MiniStack has no archives to serve), each piece only once.
  const devMaster = loadEnv(mode, import.meta.dirname, "").DEV_MASTER_URL;
  // CI's e2e runs must not read the prod CDN: their requests used up its
  // CloudFront allowance. Dropping DEV_MASTER_URL from a webServer in
  // playwright.config.ts stops the server starting, which turns the job red.
  if (command === "serve" && process.env.CI && !devMaster)
    throw new Error("CI must set DEV_MASTER_URL: unset, /master reads prod");
  const master = devMaster ? new URL(devMaster) : null;
  const masterPrefix = master?.pathname.replace(/\/$/, "") ?? "";
  return {
    // Pin the dev port. strictPort makes Vite fail loudly if 5173 is taken
    // (e.g. an orphaned server from a prior session) instead of silently
    // falling back to 5174 — which the API's CORS_ORIGIN (localhost:5173)
    // would then reject, surfacing as a confusing "CORS request did not
    // succeed" rather than the real cause.
    server: {
      port: 5173,
      strictPort: true,
      // Not proxied when unset: masterCachePlugin answers it.
      proxy: master
        ? {
            // The Protomaps PMTiles archive lives behind the web distribution's
            // ordered /master/* behaviour, so in PROD it is same-origin and needs
            // nothing. In dev the app is on localhost, and the CDN sends no
            // Access-Control-Allow-Origin — CloudFront custom response-headers
            // policies are gated behind the AWS Business plan, so CORS can't simply
            // be switched on. Proxying keeps the archive same-origin in dev too,
            // which also means the app never needs a CDN base URL: it always
            // fetches /master/* from its own origin.
            "/master": {
              target: master.origin,
              changeOrigin: true,
              rewrite: (p: string) => masterPrefix + p,
            },
          }
        : undefined,
    },
    plugins: [
      react(),
      cspMetaPlugin(),
      maplibreWorkerPlugin(),
      browserCheckPlugin(),
      !master && masterCachePlugin(),
    ],
    build: {
      // The browser floor: docs/decisions/0042-logjam-web-needs-the-popover-api.md.
      target: ["safari17", "chrome114", "firefox125"],
      rolldownOptions: { input: buildInputs(mode) },
    },
    // The GeoPDF render worker (src/geoPdf/worker.ts) imports these only from a
    // worker, which the dependency scan does not follow. Found at run time,
    // each makes the dev server re-optimise and reload the page mid-render.
    optimizeDeps: {
      // Both pages: with `build.rolldownOptions.input` set the scan crawls
      // only the build's inputs, and a dependency only the bench page
      // imports, found at run time, would re-optimise mid-render.
      entries: ["index.html", "geopdf-bench.html"],
      include: [
        "@cantoo/pdf-lib",
        // Only the GeoPDF worker imports these, which the scan does not follow.
        "@maplibre/maplibre-gl-style-spec",
        "@mapbox/vector-tile",
        "geomagnetism",
        "pbf",
        "pmtiles",
      ],
    },
    resolve: {
      alias: {
        "@styles": path.resolve(import.meta.dirname, "src/styles"),
      },
    },
  };
});
