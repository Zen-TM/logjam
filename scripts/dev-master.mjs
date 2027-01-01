#!/usr/bin/env node
// Serves master/* to a dev client: what's in MiniStack's topo bucket wins,
// everything else comes from the prod CDN through a cache on disk
// (master-cache.mjs), so one new file can be tried on the real basemap.
// Setup: README.md, Local Development.
import http from "node:http";
import { masterCache } from "./master-cache.mjs";

const LOCAL = "http://127.0.0.1:4566/logjam-topo-local";
const PORT = 4567;
const fromCdn = masterCache();

http
  .createServer((req, res) => {
    // Closed: on a reused connection through `adb reverse`, the phone's
    // PMTiles reader got a garbled status line.
    res.setHeader("connection", "close");
    let handedOver = false;
    const askCdn = () => {
      if (handedOver) return;
      handedOver = true;
      fromCdn(req, res);
    };
    const headers = req.headers.range ? { range: req.headers.range } : {};
    const local = http.request(
      LOCAL + req.url,
      { method: req.method, headers },
      (found) => {
        if (found.statusCode === 404) {
          found.resume();
          askCdn();
          return;
        }
        res.writeHead(found.statusCode, {
          ...found.headers,
          connection: "close",
        });
        found.pipe(res);
      },
    );
    // No MiniStack: the CDN has everything it would have fallen back to.
    local.on("error", () => {
      if (!handedOver && res.headersSent) res.destroy();
      else askCdn();
    });
    local.end();
  })
  .listen(PORT, "127.0.0.1");
