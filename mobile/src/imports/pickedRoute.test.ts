import { describe, expect, it } from "vitest";

import { routePickedFile } from "./pickedRoute";

const bytes = (head: string | Uint8Array) =>
  typeof head === "string" ? new TextEncoder().encode(head) : head;

describe("routePickedFile", () => {
  // Mutation that turns it red: route by the name's extension alone.
  it.each([
    ["map.bin", "%PDF-1.7", { to: "geoPdf" }],
    ["map.gpx", "%PDF-1.7", { to: "geoPdf" }],
    ["walk", "<?xml?><gpx >", { to: "vector", name: "walk.gpx" }],
    ["walk.GPX", "<gpx >", { to: "vector", name: "walk.GPX" }],
    ["walk.zip", "PK\x03\x04", { to: "vector", name: "walk.zip.kmz" }],
    ["walk.json", '{"type":1}', { to: "vector", name: "walk.json" }],
    ["walk.txt", "<kml >", { to: "vector", name: "walk.txt.kml" }],
    ["list.csv", "name,lat", { to: "csv" }],
    ["scan.pdf", "junk %PDF", { to: "geoPdf" }],
    ["walk.gpx", "<!-- long -->", { to: "vector", name: "walk.gpx" }],
    ["photo.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { to: "unknown" }],
  ])("%s holding %j", (name, head, route) => {
    expect(routePickedFile(name, bytes(head))).toEqual(route);
  });
});
