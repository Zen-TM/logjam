import { describe, expect, it } from "vitest";
import { addPlaceRoutes, fileRoutes } from "./placeRoute.js";
import { MAX_ROUTES_PER_PLACE, MAX_ROUTE_POINTS } from "./routeValidation.js";
import { parseVectorImport } from "./vectorImport.js";

const trkpt = (lat: number, lon: number) =>
  `<trkpt lat="${lat}" lon="${lon}"><ele>100</ele><time>2026-01-02T03:04:05Z</time></trkpt>`;
const trk = (name: string, ...segments: string[]) =>
  `<trk><name>${name}</name>${segments.map((s) => `<trkseg>${s}</trkseg>`).join("")}</trk>`;
const gpx = (...tracks: string[]) =>
  parseVectorImport(
    "a.gpx",
    `<?xml version="1.0"?><gpx version="1.1" creator="t"><wpt lat="1" lon="2"/>${tracks.join("")}</gpx>`,
  );

describe("fileRoutes", () => {
  // Mutation: make a route per segment, or keep a position's height.
  it("is one route per track, its segments joined, with no times or heights", () => {
    const parsed = gpx(
      trk(
        "Walk in",
        trkpt(-33, 150) + trkpt(-33.1, 150.1),
        trkpt(-33.2, 150.2),
      ),
      trk("Exit", trkpt(-33.3, 150.3) + trkpt(-33.4, 150.4)),
    );
    expect(fileRoutes(parsed, "Day out")).toEqual([
      {
        name: "Walk in",
        points: [
          [150, -33],
          [150.1, -33.1],
          [150.2, -33.2],
        ],
      },
      {
        name: "Exit",
        points: [
          [150.3, -33.3],
          [150.4, -33.4],
        ],
      },
    ]);
  });

  it("names a single track after the file, and fits it to the point cap", () => {
    const zigzag = Array.from({ length: MAX_ROUTE_POINTS * 2 }, (_, i) =>
      trkpt(-33 + (i % 2) * 0.001, 150 + i * 0.0001),
    ).join("");
    const [route] = fileRoutes(gpx(trk("trk", zigzag)), "Day out");
    expect(route!.name).toBe("Day out");
    expect(route!.points.length).toBeLessThanOrEqual(MAX_ROUTE_POINTS);
  });

  it("refuses a file with no line", () => {
    expect(() => fileRoutes(gpx(), "x")).toThrow();
  });
});

describe("addPlaceRoutes", () => {
  const drafts = [
    { name: "a", points: [] },
    { name: "b", points: [] },
  ];

  // Mutation: create before counting the room.
  it("refuses whole, before anything is written, when the tracks don't fit", async () => {
    const written: string[] = [];
    await expect(
      addPlaceRoutes({
        drafts,
        held: MAX_ROUTES_PER_PLACE - 1,
        create: async (d) => written.push(d.name),
        remove: async () => {},
      }),
    ).rejects.toThrow("This file has 2 tracks and the place has room for 1.");
    expect(written).toEqual([]);
  });

  // Mutation: drop the removal in the catch.
  it("takes back what went in when a later write fails", async () => {
    const removed: string[] = [];
    await expect(
      addPlaceRoutes({
        drafts,
        held: 0,
        create: async (d) => {
          if (d.name === "b") throw new Error("offline");
          return d.name;
        },
        remove: async (name) => removed.push(name),
      }),
    ).rejects.toThrow("offline");
    expect(removed).toEqual(["a"]);
  });
});
