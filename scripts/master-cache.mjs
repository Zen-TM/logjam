// Answers master/* reads from the prod CDN for a dev map, keeping each byte
// range on disk, so a piece of map crosses prod's CloudFront allowance once per
// machine. Used by frontend/vite.config.ts and scripts/dev-master.mjs.
// Guard: frontend/src/masterCache.test.ts.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const CDN = "https://tiles.logjam.earth";
/** How long an archive's ETag is trusted before the CDN is asked again. */
const ETAG_TTL_MS = 10 * 60 * 1000;
const PASSED_ON = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "last-modified",
  "cache-control",
];

const hash = (text) => createHash("sha256").update(text).digest("hex");

/**
 * An archive can be republished under the same name, and one map must not mix
 * ranges of two builds, so ranges are kept per ETag and an older build's are
 * deleted. A read without a Range header (weather, `latest.json`) is never
 * kept: those files change under one name.
 */
// ponytail: no size limit; add eviction if a dev machine's folder grows too big.
export function masterCache({
  cdn = CDN,
  dir = path.join(
    process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"),
    "logjam-master",
  ),
} = {}) {
  /** Archive path → its ETag and when that was read. */
  const etags = new Map();

  const ask = (pathname, method, range) =>
    fetch(cdn + pathname, {
      method,
      headers: {
        "user-agent": "logjam-dev-master", // no UA: CDN 403
        "accept-encoding": "identity",
        ...(range ? { range } : {}),
      },
    });

  async function etagOf(pathname) {
    const known = etags.get(pathname);
    if (known && Date.now() - known.at < ETAG_TTL_MS) return known.etag;
    const etag = (await ask(pathname, "HEAD")).headers.get("etag");
    if (etag) etags.set(pathname, { etag, at: Date.now() });
    return etag;
  }

  async function keep(archive, etag, range, headers, body) {
    const build = path.join(archive, hash(etag));
    await mkdir(build, { recursive: true });
    for (const other of await readdir(archive))
      if (other !== hash(etag))
        await rm(path.join(archive, other), { recursive: true, force: true });
    const file = path.join(build, hash(range));
    const partial = `${file}.${process.pid}.${Math.random()}`;
    await writeFile(
      partial,
      Buffer.concat([Buffer.from(`${JSON.stringify(headers)}\n`), body]),
    );
    await rename(partial, file);
  }

  async function answer(req, res) {
    const { pathname } = new URL(req.url, cdn);
    const range = req.headers.range;
    const archive = path.join(dir, hash(pathname));
    if (req.method === "GET" && range) {
      const etag = await etagOf(pathname);
      const kept =
        etag &&
        (await readFile(path.join(archive, hash(etag), hash(range))).catch(
          () => null,
        ));
      if (kept) {
        const end = kept.indexOf("\n");
        res.writeHead(206, JSON.parse(kept.subarray(0, end).toString()));
        res.end(kept.subarray(end + 1));
        return;
      }
    }
    const found = await ask(pathname, req.method, range);
    const headers = Object.fromEntries(
      PASSED_ON.flatMap((name) => {
        const value = found.headers.get(name);
        return value === null ? [] : [[name, value]];
      }),
    );
    // fetch has unzipped the body, so the length it came with is wrong.
    if (found.headers.has("content-encoding")) delete headers["content-length"];
    if (req.method === "GET" && range && found.status === 206 && headers.etag) {
      const body = Buffer.from(await found.arrayBuffer());
      headers["content-length"] = String(body.length);
      etags.set(pathname, { etag: headers.etag, at: Date.now() });
      res.writeHead(206, headers);
      res.end(body);
      // A full disk costs the copy, not the map.
      await keep(archive, headers.etag, range, headers, body).catch((error) =>
        console.warn(`master-cache: ${error.message}`),
      );
      return;
    }
    res.writeHead(found.status, headers);
    if (found.body) await pipeline(Readable.fromWeb(found.body), res);
    else res.end();
  }

  return (req, res) =>
    answer(req, res).catch((error) => {
      // A client that hung up, or no network: not a reason to stop the server.
      if (!res.headersSent) res.writeHead(502).end(String(error.message));
      else res.destroy();
    });
}
