import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lat2tileY,
  lon2tileX,
  type SharpenedArea,
  areaExportTooLargeSentence,
  setDisplayUnits,
  geoPdfTooLargeSentence,
  MAP_TERRAIN,
  TERRAIN_LAYER_DEFAULTS,
} from "@logjam/shared";
import { apiFetch } from "../../placeUtils";
import type { GeoPdfProgress, GeoPdfRenderInput } from "../../geoPdf/types";
import { downloadBlob } from "../../download";
import GeoPdfDialog from "./GeoPdfDialog";
import { GEOPDF_SETTINGS_KEY } from "./geoPdfSettings";
import type { TBbox } from "../map/Map";
import type { CompletedTopoJob } from "../../topoLayerTypes";
import { ToastProvider } from "../feedback/ToastProvider";

vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  apiFetch: vi.fn(async () => ({})),
}));

// The renderer is its own chunk and needs a worker; tests drive its answer.
const renderGeoPdf = vi.hoisted(() => vi.fn());
const prefetchGeoPdf = vi.hoisted(() => vi.fn());
// A test holds the renderer chunk back by replacing `wait`.
const clientGate = vi.hoisted(() => ({ wait: Promise.resolve() }));
vi.mock("./loadGeoPdfClient", () => ({
  loadGeoPdfClient: async () => {
    await clientGate.wait;
    return { renderGeoPdf, prefetchGeoPdf };
  },
}));
vi.mock("../../download", () => ({ downloadBlob: vi.fn() }));
type RenderOpts = {
  signal?: AbortSignal;
  onProgress?: (p: GeoPdfProgress) => void;
};
const okResult = {
  ok: true as const,
  pdf: new Blob(["%PDF"]),
  fileName: "logjam-geopdf.pdf",
};
const rendered = () =>
  renderGeoPdf.mock.calls.map(([input]) => input as GeoPdfRenderInput);

// A fixed list, so the test does not move with the real catalogue.
vi.mock("../map/baseLayers", () => ({
  BASE_LAYERS: [
    { id: "six-topo", name: "Topo", kind: "raster", tiles: [] },
    { id: "six-imagery", name: "Imagery", kind: "raster", tiles: [] },
    { id: "osm-cycle", name: "Cycle", kind: "raster", tiles: [] },
  ],
}));

// jsdom has no matchMedia, ResizeObserver, scrollIntoView or modal <dialog>.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
}));
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
// jsdom has no Popover API either; a disabled button's reason is a tooltip.
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.mocked(apiFetch).mockClear();
  renderGeoPdf.mockReset();
  renderGeoPdf.mockResolvedValue(okResult);
  prefetchGeoPdf.mockReset();
  vi.mocked(downloadBlob).mockClear();
});

function dialog({
  open,
  onClose = () => {},
  onSelectOnMap = () => {},
  activeLayerId = "six-topo",
  ...props
}: {
  open: boolean;
  activeLayerId?: string;
  onSelectOnMap?: (...args: unknown[]) => void;
  pendingExtent?: TBbox | null;
  pendingScale?: number | null;
  mapCenter?: { lat: number; lng: number; zoom: number } | null;
  completedTopoJobs?: CompletedTopoJob[];
  lidarBlocks?: Parameters<typeof GeoPdfDialog>[0]["lidarBlocks"];
  topoJobsLoaded?: boolean;
  onClose?: () => void;
  areaSeed?: TBbox | null;
  sharpenedAreas?: SharpenedArea[];
  onPickArea?: () => void;
  pendingArea?: TBbox | null;
  terrainLayers?: typeof TERRAIN_LAYER_DEFAULTS;
}) {
  return (
    <ToastProvider>
      <GeoPdfDialog
        open={open}
        onClose={onClose}
        onSelectOnMap={onSelectOnMap}
        pendingExtent={null}
        pendingScale={null}
        activeLayerId={activeLayerId}
        terrainLayers={TERRAIN_LAYER_DEFAULTS}
        completedTopoJobs={[]}
        slopeBands={[]}
        {...props}
      />
    </ToastProvider>
  );
}

// The form is filled once per genuine open. "Select on map" closes the dialog
// and reopens it, which is not a new open: edits made before the pick must
// survive it. Mutation: drop the `seededView` gate around the open-time seed.
describe("GeoPdfDialog, across a Select on map round trip", () => {
  it("keeps edits made before the pick", async () => {
    let selectOnMap = () => {};
    const props = { onSelectOnMap: () => selectOnMap() };
    localStorage.setItem(
      GEOPDF_SETTINGS_KEY,
      JSON.stringify({ paperSize: "A3" }),
    );
    const { rerender } = render(dialog({ open: true, ...props }));
    fireEvent.click(screen.getByRole("radio", { name: "A5" }));

    selectOnMap = () => rerender(dialog({ open: false, ...props }));
    fireEvent.click(screen.getByRole("button", { name: "Pick on the map" }));
    rerender(dialog({ open: true, ...props }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(paper("A5").ariaChecked).toBe("true");
  });
});

const paper = (name: string) => screen.getByRole("radio", { name });
const extent: TBbox = { north: -33.6, south: -33.7, east: 150.3, west: 150.2 };
const posted = () => rendered().map((input) => input.config);

// An area picked on the map is the dialog's own doing, so closing right after
// it asks nothing; touching a setting does. Mutation: call `setDirty(true)`
// where the picked extent is applied.
describe("GeoPdfDialog, closing", () => {
  const closeButton = () => screen.getByRole("button", { name: "Close" });

  it("closes without asking when only the picked area is set", () => {
    const onClose = vi.fn();
    render(
      dialog({
        open: true,
        onClose,
        pendingExtent: extent,
        pendingScale: 50000,
      }),
    );
    fireEvent.click(closeButton());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("asks once a setting has been touched", () => {
    const onClose = vi.fn();
    render(
      dialog({
        open: true,
        onClose,
        pendingExtent: extent,
        pendingScale: 50000,
      }),
    );
    fireEvent.click(paper("A3"));
    fireEvent.click(closeButton());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Discard this map?")).toBeTruthy();
  });
});

// The last settings come back, and only they. Mutations: store the whole
// config (the title and extent land in localStorage); stop reading it back on
// open.
describe("GeoPdfDialog, remembers the last settings", () => {
  async function makeOne() {
    render(dialog({ open: true, pendingExtent: extent, pendingScale: 50000 }));
    fireEvent.click(paper("A3"));
    fireEvent.click(paper("Landscape"));
    fireEvent.click(paper("Imagery"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Scale bar" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Title" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Map title" }), {
      target: { value: "Secret Gorge" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await vi.waitFor(() =>
      expect(localStorage.getItem(GEOPDF_SETTINGS_KEY)).not.toBe("null"),
    );
    expect(posted()).toHaveLength(1);
    cleanup();
  }

  it("opens on them after a GeoPDF is made", async () => {
    await makeOne();
    // Over New South Wales, where the mocked SIX layers print: stored paper and
    // scale re-centre a sheet with no map centre on the origin, in the ocean.
    render(
      dialog({
        open: true,
        activeLayerId: "osm-cycle",
        mapCenter: { lat: -33.65, lng: 150.25, zoom: 12 },
      }),
    );
    expect(paper("A3").ariaChecked).toBe("true");
    expect(paper("Landscape").ariaChecked).toBe("true");
    expect(paper("Imagery").ariaChecked).toBe("true");
    expect(
      (screen.getByRole("checkbox", { name: "Scale bar" }) as HTMLInputElement)
        .checked,
    ).toBe(false);
    // The scale is part of them, the title and area are not.
    expect(paper("1:50,000").ariaChecked).toBe("true");
    expect(screen.queryByRole("textbox", { name: "Map title" })).toBeNull();
  });

  it("never stores the title or the area", async () => {
    await makeOne();
    const json = localStorage.getItem(GEOPDF_SETTINGS_KEY)!;
    expect(json).toBeTruthy();
    for (const secret of ["Secret", "33.6", "150.2", "extent", "title"])
      expect(json).not.toContain(secret);
  });

  it("falls back to the defaults for a value that no longer validates", () => {
    localStorage.setItem(
      GEOPDF_SETTINGS_KEY,
      JSON.stringify({ paperSize: "A0", orientation: "landscape", scale: "x" }),
    );
    render(dialog({ open: true }));
    expect(paper("A4").ariaChecked).toBe("true");
    expect(paper("Landscape").ariaChecked).toBe("true");
    expect(paper("1:25,000").ariaChecked).toBe("true");
  });

  const hillshadeOn = () =>
    screen
      .getByRole("button", { name: "Hillshade" })
      .getAttribute("aria-pressed") === "true";

  // Mutation: drop `if (c.terrainPinned) setTerrainFollowsMap(false)` and a
  // pinned choice follows the map again; or pin whatever overlays are stored.
  it("pins Terrain only when it was pinned", () => {
    const open = (terrainPinned: boolean) => {
      localStorage.setItem(
        GEOPDF_SETTINGS_KEY,
        JSON.stringify({ overlays: ["contours"], terrainPinned }),
      );
      render(dialog({ open: true }));
    };
    open(true);
    expect(hillshadeOn()).toBe(false);
    cleanup();
    open(false);
    expect(hillshadeOn()).toBe(true);
  });

  // Mutation: list Land tenure with the Terrain chips again, and the Export
  // dialog groups it differently from the layers control.
  it("groups Land tenure under Overlays, as the layers control does", () => {
    render(dialog({ open: true }));
    const group = (name: string) => screen.getByRole("group", { name });
    expect(
      within(group("Overlays")).queryByRole("button", { name: "Land tenure" }),
    ).toBeTruthy();
    expect(
      within(group(MAP_TERRAIN.title)).queryByRole("button", {
        name: "Land tenure",
      }),
    ).toBeNull();
  });

  // Mutation: apply the stored base layer over the map's, and Export opens on
  // a base the map is not showing.
  it("opens on the map's own base layer, not the last one printed", () => {
    localStorage.setItem(
      GEOPDF_SETTINGS_KEY,
      JSON.stringify({ baseLayer: "six-imagery" }),
    );
    render(dialog({ open: true, activeLayerId: "six-topo" }));
    expect(screen.getByRole("radio", { name: "Topo" }).ariaChecked).toBe(
      "true",
    );
  });

  // Mutation: drop the unprintable note, and the Layers list offers a basemap the
  // Export list silently lacks.
  it("says why a basemap the map offers is not here", () => {
    render(dialog({ open: true }));
    expect(screen.getByText(/Cycle can't be printed/)).toBeTruthy();
  });

  // Mutation: stop passing the dialog's own base layers to `readSettings`.
  it("takes a stored base layer the dialog offers, not one it does not", () => {
    localStorage.setItem(
      GEOPDF_SETTINGS_KEY,
      JSON.stringify({ baseLayer: "six-imagery" }),
    );
    render(dialog({ open: true, activeLayerId: "osm-cycle" }));
    expect(screen.getByRole("radio", { name: "Imagery" }).ariaChecked).toBe(
      "true",
    );
    cleanup();

    // A base its provider's terms keep off the print, stored before they did.
    localStorage.setItem(
      GEOPDF_SETTINGS_KEY,
      JSON.stringify({ baseLayer: "osm-cycle" }),
    );
    render(dialog({ open: true }));
    expect(screen.queryByRole("radio", { name: "Cycle" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Topo" }).ariaChecked).toBe(
      "true",
    );
  });

  it("opens on the defaults when what is stored is not JSON", () => {
    localStorage.setItem(GEOPDF_SETTINGS_KEY, "{oops");
    render(dialog({ open: true }));
    expect(paper("A4").ariaChecked).toBe("true");
  });
});

// "Pick on the map" opens the map on the base layer chosen HERE, so the
// frame sits on what will be printed (shared/DESIGN.md §11), and the latest
// pick wins on every visit. App holds it only for the length of the framing and
// never writes the user's own layer (`geoPdfFraming.test.ts`).
//
// Mutation: stop passing `selectedBaseLayer` as the fifth argument, or pass the
// `activeLayerId` prop instead.
describe("GeoPdfDialog, drawing the area", () => {
  it("hands the map the base layer chosen in the dialog, each visit", () => {
    const handed: unknown[] = [];
    render(
      dialog({
        open: true,
        onSelectOnMap: (...args) => handed.push(args[4]),
      }),
    );
    const draw = () =>
      fireEvent.click(screen.getByRole("button", { name: "Pick on the map" }));

    // Seeded from the map's own layer, until something else is picked.
    draw();
    fireEvent.click(screen.getByRole("radio", { name: "Imagery" }));
    draw();
    fireEvent.click(screen.getByRole("radio", { name: "Topo" }));
    draw();

    expect(handed).toEqual(["six-topo", "six-imagery", "six-topo"]);
  });
});

// The Title follows a file name typed first, until it is typed in itself; the
// file name is only what is typed there, and empty it is the title's (else
// logjam-geopdf). Mutations: make `touched` follow `value !== ""` (a cleared
// field snaps back), let Title off or on change the File name text, or drop
// the file name from the render input.
describe("GeoPdfDialog, file name and title", () => {
  const title = () => screen.getByRole("textbox", { name: "Map title" });
  const file = () => screen.getByRole("textbox", { name: "File name" });
  const value = (field: HTMLElement) => (field as HTMLInputElement).value;
  const type = (field: HTMLElement, text: string) =>
    fireEvent.change(field, { target: { value: text } });
  const toggleTitle = () =>
    fireEvent.click(screen.getByRole("checkbox", { name: "Title" }));
  const makeIt = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await vi.waitFor(() => expect(rendered()).toHaveLength(1));
    return rendered()[0]!;
  };
  const open = (titleOn = true) => {
    render(dialog({ open: true, pendingExtent: extent, pendingScale: 50000 }));
    if (titleOn) toggleTitle();
  };

  it("takes the file name from the title when the field is empty", async () => {
    open();
    type(title(), "Claustral");
    expect(value(file())).toBe("");
    expect(file().getAttribute("placeholder")).toBe("Claustral");
    const input = await makeIt();
    expect(input.fileName).toBeUndefined();
    expect(input.config.elements.title).toBe("Claustral");
  });

  it("shows a file name typed first as the title, until the title is typed", async () => {
    open();
    type(file(), "Trip notes");
    expect(value(title())).toBe("Trip notes");
    const input = await makeIt();
    expect(input.fileName).toBe("Trip notes");
    expect(input.config.elements.title).toBe("Trip notes");
  });

  it("lets the two differ once both are typed in", async () => {
    open();
    type(title(), "Claustral Canyon");
    type(file(), "claustral-a4");
    expect(value(title())).toBe("Claustral Canyon");
    const input = await makeIt();
    expect(input.fileName).toBe("claustral-a4");
    expect(input.config.elements.title).toBe("Claustral Canyon");
  });

  it("leaves a cleared field empty rather than snapping back", async () => {
    open();
    type(file(), "Trip notes");
    type(title(), "Claustral");
    type(title(), "");
    expect(value(title())).toBe("");
    expect(value(file())).toBe("Trip notes");
    type(file(), "");
    expect(value(file())).toBe("");
    expect(value(title())).toBe("");
    const input = await makeIt();
    expect(input.config.elements.title).toBe("");
  });

  it("never changes the File name text when Title is toggled", () => {
    open();
    type(title(), "Claustral");
    toggleTitle();
    expect(value(file())).toBe("");
    expect(file().getAttribute("placeholder")).toBe("logjam-geopdf");
    toggleTitle();
    type(file(), "Trip notes");
    toggleTitle();
    expect(value(file())).toBe("Trip notes");
    toggleTitle();
    expect(value(file())).toBe("Trip notes");
    expect(value(title())).toBe("Claustral");
  });

  it("is optional: with no title and nothing typed, the file takes its default", async () => {
    open(false);
    expect(value(file())).toBe("");
    const input = await makeIt();
    expect(input.fileName).toBeUndefined();
    expect(input.config.elements.title).toBeUndefined();
  });

  it("starts empty again after a genuine close, and keeps what was typed over a map round trip", () => {
    const props = { onSelectOnMap: () => rerenderWith(false) };
    const rerenderWith = (isOpen: boolean) =>
      rerender(dialog({ open: isOpen, ...props }));
    const { rerender } = render(dialog({ open: true, ...props }));
    toggleTitle();
    type(title(), "Claustral");
    type(file(), "claustral-a4");

    fireEvent.click(screen.getByRole("button", { name: "Pick on the map" }));
    rerenderWith(true);
    expect(value(title())).toBe("Claustral");
    expect(value(file())).toBe("claustral-a4");

    rerender(dialog({ open: false }));
    rerender(dialog({ open: true }));
    expect(value(file())).toBe("");
    toggleTitle();
    expect(value(title())).toBe("");
  });
});

// The Area row leads with its two ways to set the area. Mutation: colour
// Pick on the map before anything is picked, or leave Type the coordinates
// the same colour closed and open.
describe("GeoPdfDialog, the Area row", () => {
  const lit = (name: string) =>
    screen.getByRole("button", { name }).className.includes("filled");

  it("lights Pick on the map only once the area is picked, and has no tabs", () => {
    const { rerender } = render(dialog({ open: true }));
    expect(screen.queryByRole("radio", { name: "Type the edges" })).toBeNull();
    expect(lit("Pick on the map")).toBe(false);
    rerender(
      dialog({ open: true, pendingExtent: extent, pendingScale: 50000 }),
    );
    expect(lit("Pick on the map")).toBe(true);
  });

  it("lights Type the coordinates while the edges are open", () => {
    render(dialog({ open: true }));
    expect(lit("Type the coordinates")).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Type the coordinates" }),
    );
    expect(lit("Type the coordinates")).toBe(true);
    expect(lit("Pick on the map")).toBe(false);
  });

  it("lights Pick on the map for a GIS format only when the box was drawn, never for a seed", () => {
    const { rerender } = render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    expect(lit("Pick on the map")).toBe(false);
    expect(
      screen
        .getByRole("button", { name: "Type the coordinates" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    rerender(dialog({ open: true, areaSeed: seed, pendingArea: seed }));
    expect(lit("Pick on the map")).toBe(true);
  });

  // Mutation: leave Pick lit when the edges open, or keep the edges open when a
  // pick is confirmed.
  it("makes Pick and Type the coordinates one choice", () => {
    const { rerender } = render(dialog({ open: true }));
    fireEvent.click(
      screen.getByRole("button", { name: "Type the coordinates" }),
    );
    rerender(
      dialog({ open: true, pendingExtent: extent, pendingScale: 50000 }),
    );
    expect(lit("Pick on the map")).toBe(true);
    expect(lit("Type the coordinates")).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Type the coordinates" }),
    );
    expect(lit("Pick on the map")).toBe(false);
    expect(lit("Type the coordinates")).toBe(true);
  });

  // Mutation: show the clear button before a pick, or leave Pick lit after it.
  it("clears a picked area from the button beside Pick", () => {
    const { rerender } = render(dialog({ open: true }));
    expect(
      screen.queryByRole("button", { name: "Clear the picked area" }),
    ).toBeNull();
    rerender(
      dialog({ open: true, pendingExtent: extent, pendingScale: 50000 }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Clear the picked area" }),
    );
    expect(lit("Pick on the map")).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Clear the picked area" }),
    ).toBeNull();
  });

  // Same rules for a GIS format. Mutations: drop `setGisCoordsOpen(false)` from
  // the confirmed pick, `setGisPicked(false)` from the Type toggle, or the
  // `onClear` that forgets the pick.
  it("makes Pick and Type the coordinates one choice for a GIS format, and clears", () => {
    const other: TBbox = {
      north: -33.5,
      south: -33.6,
      east: 150.4,
      west: 150.3,
    };
    const clear = () =>
      screen.queryByRole("button", { name: "Clear the picked area" });
    const typed = () =>
      screen
        .getByRole("button", { name: "Type the coordinates" })
        .getAttribute("aria-expanded") === "true";
    const { rerender } = render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    expect(clear()).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Type the coordinates" }),
    );
    expect(typed()).toBe(true);
    rerender(dialog({ open: true, areaSeed: seed, pendingArea: seed }));
    expect(lit("Pick on the map")).toBe(true);
    expect(typed()).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Type the coordinates" }),
    );
    expect(lit("Pick on the map")).toBe(false);
    expect(clear()).toBeNull();

    rerender(dialog({ open: true, areaSeed: seed, pendingArea: other }));
    expect(lit("Pick on the map")).toBe(true);
    fireEvent.click(clear() as HTMLElement);
    expect(lit("Pick on the map")).toBe(false);
    expect(clear()).toBeNull();
  });
});

const coordsButton = () =>
  screen.getByRole("button", { name: "Type the coordinates" });
const typeEdges = () => fireEvent.click(coordsButton());
const isTypingEdges = () =>
  coordsButton().getAttribute("aria-expanded") === "true";

// Coordinates and the edges wait behind Type the coordinates, which starts
// folded; Make it opens it when a field inside needs fixing, or the banner
// would point at a field nobody can see. With no map centre the seeded extent
// is all zeros, so North is not above South. Mutation: drop
// `setAreaView("edges")` from handleGenerate.
describe("GeoPdfDialog, Type the coordinates", () => {
  it("starts folded and opens on Make it when an edge needs fixing", () => {
    render(dialog({ open: true }));
    expect(isTypingEdges()).toBe(false);
    expect(screen.queryByRole("textbox", { name: "North" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));

    expect(isTypingEdges()).toBe(true);
    expect(screen.getByText("A field below needs fixing first.")).toBeTruthy();
  });

  // Typing an edge moves the box: the opposite edge follows by the same step
  // and East and West refit the paper. Mutation: make `applyNorthChange` set
  // only the north edge (a resize), and South stays put.
  it("moves the box when a GeoPDF edge is typed, the other edges following", () => {
    render(
      dialog({
        open: true,
        pendingExtent: {
          north: -33.7,
          south: -33.75,
          east: 150.35,
          west: 150.3,
        },
        pendingScale: 25000,
      }),
    );
    typeEdges();
    const edge = (name: string) =>
      Number.parseFloat(
        (screen.getByRole("textbox", { name }) as HTMLInputElement).value,
      );
    const before = {
      south: edge("South"),
      east: edge("East"),
      west: edge("West"),
    };

    const north = screen.getByRole("textbox", { name: "North" });
    fireEvent.change(north, { target: { value: "-33.69" } });
    fireEvent.blur(north);

    expect(edge("North")).toBeCloseTo(-33.69, 5);
    expect(edge("South")).toBeCloseTo(before.south + 0.01, 5);
    // The paper's ratio refits the other axis, about its centre.
    expect(edge("East") - edge("West")).not.toBeCloseTo(
      before.east - before.west,
      5,
    );
    expect((edge("East") + edge("West")) / 2).toBeCloseTo(
      (before.east + before.west) / 2,
      5,
    );
  });

  // A map panned round the world reports longitudes past 180; the sheet is the
  // ground they wrap to, or its Terrain tiles are asked for outside the world.
  // Mutation: use `pendingExtent` as it is where the pick is applied (drop
  // `wrapBox`), and West reads 510.2.
  it("reads a sheet picked in another world copy as the ground it shows", () => {
    const turned = {
      ...extent,
      west: extent.west + 360,
      east: extent.east + 360,
    };
    render(dialog({ open: true, pendingExtent: turned, pendingScale: 50000 }));
    typeEdges();
    const edge = (name: string) =>
      Number.parseFloat(
        (screen.getByRole("textbox", { name }) as HTMLInputElement).value,
      );
    expect(edge("West")).toBeCloseTo(extent.west, 5);
    expect(edge("East")).toBeCloseTo(extent.east, 5);
    expect(edge("North")).toBeCloseTo(extent.north, 5);
  });

  // Mutation: pass `center.lng` as it is to `extentFromCentreAndSize` in
  // `centredOn` (drop `wrapLon`), and the sheet seeded from a map centre a turn
  // over reads 510.25.
  it("seeds the sheet from a map centre in another world copy as the ground it shows", () => {
    render(
      dialog({
        open: true,
        mapCenter: { lat: -33.65, lng: 150.25 + 360, zoom: 12 },
      }),
    );
    typeEdges();
    const edge = (name: string) =>
      Number.parseFloat(
        (screen.getByRole("textbox", { name }) as HTMLInputElement).value,
      );
    const middle = (edge("West") + edge("East")) / 2;
    expect(middle).toBeCloseTo(150.25, 4);
  });

  // The lock and the pivot are gone: typing an edge moves the box. Mutation:
  // bring either control back.
  it("has no pivot or lock, and shows the four edges", () => {
    render(dialog({ open: true }));
    typeEdges();
    expect(screen.queryByRole("radiogroup", { name: "Pivot" })).toBeNull();
    expect(
      screen.queryByRole("radiogroup", { name: "Typing an edge" }),
    ).toBeNull();
    for (const name of ["North", "South", "East", "West"])
      expect(screen.getByRole("textbox", { name })).toBeTruthy();
  });
});

// The NSW series are chips; Other opens the typed field. The scale picked
// is the one the map frames at. Mutations: stop applying a preset's scale;
// show the field for a preset.
describe("GeoPdfDialog, the scale tooltip", () => {
  const tip = () => {
    const button = screen.getByRole("button", { name: "About scale" });
    return document.getElementById(
      button.getAttribute("aria-describedby") ?? "",
    )?.textContent;
  };

  // Mutation: write "250 m" into the tooltip in place of `formatScaleStep(250)`.
  it("gives the ground half in the reader's units", () => {
    render(dialog({ open: true }));
    expect(tip()).toBe(
      "1:25,000 means 1 cm on the paper is 250 m on the ground.",
    );
    cleanup();
    setDisplayUnits("imperial");
    try {
      render(dialog({ open: true }));
      expect(tip()).toBe(
        "1:25,000 means 1 cm on the paper is 820 ft on the ground.",
      );
    } finally {
      setDisplayUnits("metric");
    }
  });
});

describe("GeoPdfDialog, scale", () => {
  it("frames at the preset picked, and types any other under Other", () => {
    const scales: unknown[] = [];
    render(
      dialog({
        open: true,
        onSelectOnMap: (...args) => scales.push(args[3]),
      }),
    );
    const pick = () =>
      fireEvent.click(screen.getByRole("button", { name: "Pick on the map" }));
    const scaleField = () => screen.queryByRole("textbox", { name: "Scale" });

    expect(screen.getByRole("radio", { name: /^1:25.000$/ }).ariaChecked).toBe(
      "true",
    );
    expect(scaleField()).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /^1:50.000$/ }));
    pick();
    expect(scales).toEqual([50000]);

    fireEvent.click(screen.getByRole("radio", { name: "Other" }));
    const field = scaleField() as HTMLInputElement;
    expect(field.value).toBe("50000");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "12500" } });
    fireEvent.blur(field);
    pick();
    expect(scales).toEqual([50000, 12500]);
  });
});

// The renderer's limit, shown under the area as soon as it is passed, in the
// sentence the API would answer with. A 1° square at 1:25 000 is far past it.
// Mutation: drop `tooLarge` from the FieldError or from handleGenerate's check.
describe("GeoPdfDialog, a map too large to draw", () => {
  const box = (size: number): TBbox => ({
    north: -33.7,
    south: -33.7 - size,
    east: 150.3 + size,
    west: 150.3,
  });

  it("says so under the area, and Make it points there", () => {
    render(dialog({ open: true, pendingExtent: box(1), pendingScale: 25000 }));
    expect(screen.getByText(geoPdfTooLargeSentence())).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(screen.getByText("A field below needs fixing first.")).toBeTruthy();
  });

  it("says nothing for an ordinary sheet", () => {
    render(
      dialog({ open: true, pendingExtent: box(0.05), pendingScale: 25000 }),
    );
    expect(screen.queryByText(geoPdfTooLargeSentence())).toBeNull();
  });
});

// The statewide contours stay off a sheet that prints its own, as on the map,
// so with no LiDAR job in the area the switch could draw nothing. Mutation:
// drop the `printed` gate from the Contours chip.
describe("GeoPdfDialog, the Terrain layers", () => {
  const contours = () =>
    screen.getByRole("button", { name: "Contours" }) as HTMLButtonElement;

  it("offers contours over imagery, and says the topo sheet prints its own", () => {
    render(dialog({ open: true }));
    expect(contours().disabled).toBe(true);
    expect(screen.getByText("This map prints its own contours.")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "Imagery" }));
    expect(contours().disabled).toBe(false);
    expect(contours().getAttribute("aria-pressed")).toBe("true");
  });

  // Mutation: drop the hillshade reason from `offReason` (it stays ticked and
  // enabled over photographs), or drop the `.filter` on submit (a hillshade
  // chosen on the topo sheet is still sent over imagery).
  it("keeps hillshade off imagery: disabled, unticked, and not sent", async () => {
    vi.mocked(apiFetch).mockClear();
    render(
      dialog({
        open: true,
        pendingExtent: {
          north: -33.7,
          south: -33.75,
          east: 150.35,
          west: 150.3,
        },
        pendingScale: 25000,
        terrainLayers: { ...TERRAIN_LAYER_DEFAULTS, hillshade: true },
      }),
    );
    const hillshade = () =>
      screen.getByRole("button", { name: "Hillshade" }) as HTMLButtonElement;
    const pressed = () => hillshade().getAttribute("aria-pressed") === "true";
    expect(hillshade().disabled).toBe(false);
    expect(pressed()).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Imagery" }));
    expect(hillshade().disabled).toBe(true);
    expect(pressed()).toBe(false);
    expect(
      screen.getByText(`${MAP_TERRAIN.copy.hillshadeImagery}.`),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await vi.waitFor(() => {
      expect(rendered()).toHaveLength(1);
      expect(rendered()[0]!.config.overlays).not.toContain("hillshade");
    });
  });

  // A box made up in the open ocean, in no region.
  const ocean: TBbox = { north: -10, south: -10.05, east: -140, west: -140.05 };
  // Over imagery, which prints no contours of its own: only Hillshade is off.
  const layerButtons = ["Contours", "Slope", "Land tenure"];
  const imagery = { activeLayerId: "six-imagery" };

  // Mutation: drop the `layerMissingHere` test from `offReason` and from the
  // Land tenure chip, and a sheet in no region offers layers that draw
  // nothing; test `sheet` without `extentValid` and the unset form (no area
  // yet) says the same about NSW's own ground.
  it("says no layer is available where no region holds the sheet", () => {
    const { rerender } = render(dialog({ open: true, ...imagery }));
    for (const name of layerButtons)
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
        `${name} before an area is set`,
      ).toBe(false);

    rerender(
      dialog({
        open: true,
        ...imagery,
        pendingExtent: ocean,
        pendingScale: 25000,
      }),
    );
    for (const name of layerButtons)
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
        name,
      ).toBe(true);
    expect(screen.getAllByText("Not available here.").length).toBeGreaterThan(
      0,
    );
    expect(
      (screen.getByRole("button", { name: "Hillshade" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      screen.queryByText(`${MAP_TERRAIN.copy.hillshadeImagery}.`),
    ).toBeNull();

    rerender(
      dialog({
        open: true,
        ...imagery,
        pendingExtent: extent,
        pendingScale: 25000,
      }),
    );
    expect(
      (screen.getByRole("button", { name: "Slope" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Land tenure" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  // Mutation: drop `!layerMissingHere(sheet, id)` from `printedOverlays`, and a
  // slope ticked in NSW is still sent for a sheet outside every region.
  it("sends none of the layers the sheet's region lacks", async () => {
    render(
      dialog({
        open: true,
        pendingExtent: ocean,
        pendingScale: 25000,
        terrainLayers: {
          ...TERRAIN_LAYER_DEFAULTS,
          slope: true,
          contours: true,
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await vi.waitFor(() => {
      expect(rendered()).toHaveLength(1);
      const sent = rendered()[0]!.config.overlays;
      expect(sent).not.toContain("slope");
      expect(sent).not.toContain("contours");
    });
  });
});

// Over a job of the user's, the Terrain boxes turn on, so the job's own slope
// and shading print as they did before; once the user ticks one, the box keeps
// their choice. Mutation: leave `setTerrainFollowsMap(false)` out of
// toggleOverlay, and the unticked Slope comes back over the job.
describe("GeoPdfDialog, the Terrain layers over a LiDAR job", () => {
  const job = {
    syncRole: "owner",
    footprint: {
      type: "Polygon",
      coordinates: [
        [
          [150.31, -33.75],
          [150.33, -33.75],
          [150.33, -33.71],
          [150.31, -33.75],
        ],
      ],
    },
  } as CompletedTopoJob;
  const overJob: TBbox = {
    north: -33.7,
    south: -33.76,
    east: 150.36,
    west: 150.3,
  };
  const away: TBbox = {
    north: -33.9,
    south: -33.96,
    east: 150.36,
    west: 150.3,
  };
  const hillshade = () =>
    screen.getByRole("button", { name: "Hillshade" }) as HTMLButtonElement;
  const on = () => hillshade().getAttribute("aria-pressed") === "true";
  const at = (pendingExtent: TBbox) =>
    dialog({
      open: true,
      completedTopoJobs: [job],
      pendingExtent,
      pendingScale: 25000,
      terrainLayers: { ...TERRAIN_LAYER_DEFAULTS, hillshade: false },
    });

  it("follows the area until the user chooses", () => {
    const { rerender } = render(at(away));
    expect(on()).toBe(false);
    rerender(at(overJob));
    expect(on()).toBe(true);

    fireEvent.click(hillshade());
    rerender(at(away));
    rerender(at(overJob));
    expect(on()).toBe(false);
  });
});

// Shared places are opt-in on a printable artifact: a friend consented to
// seeing them in Logjam, not to being named on a PDF. Mutation: start the
// chip pressed.
describe("GeoPdfDialog, the Overlays group", () => {
  it("starts with My places on and Shared places off", () => {
    render(dialog({ open: true }));
    const pressed = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("My places")).toBe("true");
    expect(pressed("Shared places")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Shared places" }));
    expect(pressed("Shared places")).toBe("true");
  });
});

const seed: TBbox = { north: -33.6, south: -33.7, east: 150.3, west: 150.2 };

function chooseGis(format: "GeoTIFF" | "GeoPackage" | "MBTiles") {
  fireEvent.click(screen.getByRole("radio", { name: format }));
}

const layer = (name: string) => screen.getByRole("button", { name });

const exportPosts = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([path]) => path === "/topo-exports")
    .map(([, init]) => (init as { body: unknown }).body);

describe("Make a map, for GIS", () => {
  // Mutation: start `format` at a GIS format.
  it("opens on GeoPDF", () => {
    render(dialog({ open: true }));
    expect(
      screen
        .getByRole("radio", { name: "GeoPDF" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  // One rail holds all four formats. Mutation: split them into two groups
  // again, and a screen reader hears a "Format" with nothing checked.
  it("offers every format in one Format group", () => {
    render(dialog({ open: true }));
    const format = screen.getByRole("radiogroup", { name: "Format" });
    for (const name of ["GeoPDF", "GeoTIFF", "GeoPackage", "MBTiles"])
      expect(within(format).getByRole("radio", { name })).toBeTruthy();
  });

  // Mutation: write "GDA2020 / MGA" in the note whatever the box (the text it
  // had before regions), and a box outside New South Wales is told its files
  // are MGA when the worker warps them to UTM.
  it("names the grid the files will be in, for the box's ground", () => {
    const { unmount } = render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    expect(
      screen.getByText(/rasters in GDA2020 \/ MGA, for QGIS/),
    ).toBeTruthy();
    chooseGis("GeoPackage");
    expect(
      screen.getByText(/rasters in GDA2020 \/ MGA, and the contours/),
    ).toBeTruthy();
    unmount();

    // Bendigo: no region has terrain there, so the grid is UTM.
    const bendigo = { north: -36.7, south: -36.8, east: 144.3, west: 144.2 };
    render(dialog({ open: true, areaSeed: bendigo }));
    chooseGis("GeoTIFF");
    expect(screen.getByText(/rasters in WGS 84 \/ UTM, for QGIS/)).toBeTruthy();
  });

  // Mutation: drop the one-region branch of `exportGridLabel`, and the note
  // before a box is drawn says "the grid of the area you choose" in NSW.
  it("names the one declared region's grid before a box is drawn", () => {
    render(dialog({ open: true }));
    chooseGis("GeoTIFF");
    expect(
      screen.getByText(/rasters in GDA2020 \/ MGA, for QGIS/),
    ).toBeTruthy();
  });

  // A GIS file is a free box: no paper, and only the layers the format holds.
  // Mutation: render the GeoPDF body whatever the format, or list every layer.
  it("drops the paper and offers only the format's layers", () => {
    render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    expect(screen.queryByRole("radiogroup", { name: "Paper size" })).toBeNull();
    expect(layer("Heights")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Contours" })).toBeNull();

    chooseGis("MBTiles");
    expect(screen.queryByRole("button", { name: "Heights" })).toBeNull();
    expect(layer("Contours")).toBeTruthy();
  });

  // Mutation: post the GeoPDF's extent instead of the box, or send a layer
  // that is unticked.
  it("sends the box it was opened over, the ticked layers and the format", async () => {
    vi.mocked(apiFetch).mockClear();
    render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoPackage");
    fireEvent.click(layer("Heights"));
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));

    await vi.waitFor(() =>
      expect(exportPosts()).toEqual([
        {
          bbox: seed,
          layers: ["slope", "hillshade", "contours"],
          format: "gpkg",
        },
      ]),
    );
  });

  // Mutation: drop the `areaExportTooLarge` check from `gisAreaLimit`.
  it("refuses a box over the limit, live and at Make it", () => {
    vi.mocked(apiFetch).mockClear();
    render(
      dialog({
        open: true,
        areaSeed: { north: -33, south: -35, east: 151, west: 149 },
      }),
    );
    chooseGis("GeoTIFF");
    expect(screen.getByText(areaExportTooLargeSentence())).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(screen.getByText("A field below needs fixing first.")).toBeTruthy();
    expect(exportPosts()).toEqual([]);
  });

  // The limit reads in the reader's units; the API's own sentence, which does
  // not know them, is the same words in km. Mutation: write the sentence with
  // a fixed "100 km" in `gisAreaLimit` in place of `areaExportTooLargeText()`.
  it("gives the limit in miles for a reader on imperial units", () => {
    setDisplayUnits("imperial");
    try {
      render(
        dialog({
          open: true,
          areaSeed: { north: -33, south: -35, east: 151, west: 149 },
        }),
      );
      chooseGis("GeoTIFF");
      expect(
        screen.getByText(/A map can be up to 62\.1 mi on a side\./),
      ).toBeTruthy();
      expect(screen.queryByText(areaExportTooLargeSentence())).toBeNull();
    } finally {
      setDisplayUnits("metric");
    }
  });

  // The sentence a New South Wales reader sees as it was before the survey
  // was a hole. Mutation: reword the sentence in `AreaExportFields`.
  it("says the export is drawn from the government's survey over New South Wales", () => {
    render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    expect(
      screen.getByText(
        "What comes out is drawn from the government's survey, and it may be wrong or out of date. Don't rely on it in place of your own navigation, judgement or rescue planning.",
      ),
    ).toBeTruthy();
  });

  // An edge left wrong is not committed, so the box underneath is the last
  // good one. Mutation: drop the edge-error check from handleExportArea.
  it("sends nothing while an edge shows an error, and opens the coordinates", () => {
    vi.mocked(apiFetch).mockClear();
    render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    typeEdges();
    const north = screen.getByRole("textbox", { name: "North" });
    fireEvent.change(north, { target: { value: "-34" } });
    fireEvent.blur(north);
    typeEdges();
    expect(isTypingEdges()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(screen.getByText("A field below needs fixing first.")).toBeTruthy();
    expect(exportPosts()).toEqual([]);
    expect(isTypingEdges()).toBe(true);
  });

  // The file takes in the readable areas inside its box (the API decides the
  // same at submit, with the same areasInBox). Mutation: count every area,
  // or none.
  it("says how many sharpened areas inside the box it includes", () => {
    const x = lon2tileX(seed.west, 15);
    const y = lat2tileY(seed.north, 15);
    const area = (id: string, tiles15: SharpenedArea["tiles15"]) => ({
      id,
      zmax: 16 as const,
      tiles15,
      coverage: [0, 0, 0, 0] as const,
      contours: true,
      credit: "",
      createdAt: "2026-10-20T00:00:00.000Z",
    });
    render(
      dialog({
        open: true,
        areaSeed: seed,
        sharpenedAreas: [
          area("in", [x, y, x + 1, y + 1]),
          area("far", [x + 90, y + 90, x + 91, y + 91]),
        ],
      }),
    );
    chooseGis("GeoTIFF");
    expect(
      screen.getByText(
        "1 sharpened area inside is included, at its own detail.",
      ),
    ).toBeTruthy();
  });

  // A requirement shows on Make it, a limit live (shared/DESIGN.md §11).
  // Mutation: drop the `gisTried` gate on "Pick at least one layer."
  it("asks for a layer only once Make it is pressed without one", () => {
    render(dialog({ open: true, areaSeed: seed }));
    chooseGis("GeoTIFF");
    for (const name of ["Heights", "Slope", "Hillshade"])
      fireEvent.click(layer(name));
    expect(screen.queryByText("Pick at least one layer.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(screen.getByText("Pick at least one layer.")).toBeTruthy();
  });

  // Two clicks on one spot draw a box with no size, which the API refuses as
  // a fault. Mutation: drop the no-size branch from `gisAreaLimit`.
  it("says a box with no size needs drawing again, and sends nothing", () => {
    vi.mocked(apiFetch).mockClear();
    render(
      dialog({
        open: true,
        areaSeed: { north: -33.6, south: -33.6, east: 150.3, west: 150.3 },
      }),
    );
    chooseGis("GeoTIFF");
    expect(
      screen.getByText("That box has no size. Draw it again on the map."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(exportPosts()).toEqual([]);
  });

  // Drawing the box closes the dialog and reopens it: a round trip, not a new
  // open. Mutation: drop `setReturningFromMapSelect(true)` from the GIS pick.
  it("keeps the format across Pick on the map, and takes the drawn box", () => {
    let pick = () => {};
    const props = { onPickArea: () => pick() };
    const { rerender } = render(dialog({ open: true, ...props }));
    chooseGis("GeoTIFF");
    pick = () => rerender(dialog({ open: false, ...props }));
    fireEvent.click(screen.getByRole("button", { name: "Pick on the map" }));
    rerender(dialog({ open: true, pendingArea: seed, ...props }));

    expect(
      screen
        .getByRole("radio", { name: "GeoTIFF" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByText("9.3 km × 11.1 km")).toBeTruthy();
  });
});

// Switching Coordinates rewrites the edge text in the same step as the mode,
// or one render checks metres as degrees and every edge flashes an error.
// A MutationObserver sees that render even though the effect heals it before
// the test looks. Mutation: refresh the edge text in an effect on the
// extent (or the GIS box) again instead of in the mode handler.
describe("GeoPdfDialog, switching Coordinates", () => {
  const flashes = (open: () => void) => {
    const seen: string[] = [];
    const observer = new MutationObserver(() => {});
    open();
    observer.observe(document.body, { childList: true, subtree: true });
    for (const mode of ["E/N", "Lat/Lon", "E/N"])
      fireEvent.click(screen.getByRole("radio", { name: mode }));
    for (const record of observer.takeRecords())
      for (const node of record.addedNodes)
        if (
          node instanceof Element &&
          (node.getAttribute("role") === "alert" ||
            node.querySelector('[role="alert"]'))
        )
          seen.push(node.textContent ?? "");
    observer.disconnect();
    return seen;
  };
  const withEdges = typeEdges;

  it("flashes no error on the GeoPDF edges", () => {
    expect(
      flashes(() => {
        render(dialog({ open: true, areaSeed: seed }));
        withEdges();
      }),
    ).toEqual([]);
  });

  it("flashes no error on the GIS edges", () => {
    expect(
      flashes(() => {
        render(dialog({ open: true, areaSeed: seed }));
        chooseGis("GeoTIFF");
        withEdges();
      }),
    ).toEqual([]);
  });
});

// Make it renders in this tab. Mutations: POST /geo-pdf again; let Cancel close
// the dialog or skip `abort()`; save settings or download on a failed render.
describe("GeoPdfDialog, rendering in this tab", () => {
  const make = (props: Parameters<typeof dialog>[0] = { open: true }) => {
    render(dialog({ pendingExtent: extent, pendingScale: 50000, ...props }));
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
  };

  it("downloads, saves the settings and closes, with no /geo-pdf request", async () => {
    const onClose = vi.fn();
    make({ open: true, onClose });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(downloadBlob).toHaveBeenCalledWith(
      okResult.pdf,
      "logjam-geopdf.pdf",
    );
    expect(localStorage.getItem(GEOPDF_SETTINGS_KEY)).not.toBeNull();
    expect(
      vi.mocked(apiFetch).mock.calls.filter(([p]) => p === "/geo-pdf"),
    ).toEqual([]);
  });

  const slowRender = () => {
    const seen: { signal?: AbortSignal } = {};
    renderGeoPdf.mockImplementation(
      (_input: unknown, opts: RenderOpts) =>
        new Promise((resolve) => {
          seen.signal = opts.signal;
          opts.onProgress?.({
            phase: "drawing",
            done: 1,
            total: 4,
            fraction: 0.25,
          });
          opts.signal?.addEventListener("abort", () =>
            resolve({ ok: false, reason: "cancelled" }),
          );
        }),
    );
    return seen;
  };
  const progressDialog = () =>
    screen.getByRole("dialog", { name: "Making your GeoPDF" });
  const typeTitle = () => {
    fireEvent.click(screen.getByRole("checkbox", { name: "Title" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Map title" }), {
      target: { value: "Claustral" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "File name" }), {
      target: { value: "claustral-a4" },
    });
  };
  const formKept = () => {
    expect(
      (screen.getByRole("textbox", { name: "Map title" }) as HTMLInputElement)
        .value,
    ).toBe("Claustral");
    expect(
      (screen.getByRole("textbox", { name: "File name" }) as HTMLInputElement)
        .value,
    ).toBe("claustral-a4");
    expect(paper("A4").ariaChecked).toBe("true");
  };

  it("shows progress in its own dialog, and Cancel aborts it and keeps the form", async () => {
    const onClose = vi.fn();
    const seen = slowRender();
    render(
      dialog({
        open: true,
        onClose,
        pendingExtent: extent,
        pendingScale: 50000,
      }),
    );
    typeTitle();
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    const bar = await screen.findByRole("progressbar");
    await vi.waitFor(() =>
      expect(bar.getAttribute("aria-valuenow")).toBe("25"),
    );
    // The live region holds only the phase; the percent is the bar's value.
    expect(screen.getByRole("status").textContent).toBe("Drawing the map.");
    expect(within(progressDialog()).getByRole("progressbar")).toBe(bar);

    fireEvent.click(
      within(progressDialog()).getByRole("button", { name: "Cancel" }),
    );
    await vi.waitFor(() => expect(seen.signal?.aborted).toBe(true));
    await vi.waitFor(() =>
      expect(screen.queryByRole("progressbar")).toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(downloadBlob).not.toHaveBeenCalled();
    formKept();
  });

  // Mutation: give the progress dialog no onClose, or let the form's own
  // Cancel or Escape act while it renders.
  for (const [how, act] of [
    ["Escape", () => fireEvent.keyDown(progressDialog(), { key: "Escape" })],
    [
      "the close button",
      () =>
        fireEvent.click(
          within(progressDialog()).getByRole("button", { name: "Close" }),
        ),
    ],
  ] as const) {
    it(`${how} on the progress dialog aborts the render and keeps the form`, async () => {
      const onClose = vi.fn();
      const seen = slowRender();
      render(
        dialog({
          open: true,
          onClose,
          pendingExtent: extent,
          pendingScale: 50000,
        }),
      );
      typeTitle();
      fireEvent.click(screen.getByRole("button", { name: "Make it" }));
      await screen.findByRole("progressbar");
      act();
      await vi.waitFor(() => expect(seen.signal?.aborted).toBe(true));
      await vi.waitFor(() =>
        expect(screen.queryByRole("progressbar")).toBeNull(),
      );
      expect(onClose).not.toHaveBeenCalled();
      formKept();
    });
  }

  it("leaves the render alone when the form behind it is cancelled or escaped", async () => {
    const onClose = vi.fn();
    const seen = slowRender();
    render(
      dialog({
        open: true,
        onClose,
        pendingExtent: extent,
        pendingScale: 50000,
      }),
    );
    typeTitle();
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await screen.findByRole("progressbar");

    const form = screen.getByRole("dialog", { name: "Make a map" });
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(form, { key: "Escape" });
    expect(seen.signal?.aborted).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();
  });

  it("says so when the map is too large, and when the render fails", async () => {
    renderGeoPdf.mockResolvedValueOnce({
      ok: false,
      reason: "too-large",
    });
    make();
    expect(await screen.findByText(geoPdfTooLargeSentence())).toBeTruthy();
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(localStorage.getItem(GEOPDF_SETTINGS_KEY) ?? "null").toBe("null");

    renderGeoPdf.mockResolvedValueOnce({
      ok: false,
      reason: "failed",
    });
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(
      await screen.findByText(
        "Couldn't make the GeoPDF. Check your connection, or try another map.",
      ),
    ).toBeTruthy();
  });

  const jobOf = (id: string, syncRole: "owner" | "shared", createdAt: string) =>
    ({
      jobId: id,
      syncRole,
      createdAt,
      footprint: null,
      layers: [
        { name: "vegetation", format: "raster", pmtilesUrl: `https://v/${id}` },
      ],
      sharpened: { id: `${id}-area` },
    }) as unknown as CompletedTopoJob;

  // Mutations: pass every job's vegetation (the shared job's leaks into the
  // PDF); pass no areas (a sharee's sharpened terrain is dropped).
  it("draws only the user's own vegetation, but every readable sharpened area", async () => {
    make({
      open: true,
      completedTopoJobs: [
        jobOf("mine", "owner", "2026-01-01"),
        jobOf("theirs", "shared", "2026-01-02"),
      ],
    });
    await vi.waitFor(() => expect(rendered()).toHaveLength(1));
    const input = rendered()[0]!;
    expect(input.vegetationUrls).toEqual(["https://v/mine"]);
    expect(input.areas.map((a) => (a as { id: string }).id)).toEqual([
      "mine-area",
      "theirs-area",
    ]);
  });

  // Mutation: pass the render the jobs' areas alone, without `lidarBlocks`.
  it("reads the public LiDAR blocks beside the user's areas", async () => {
    make({
      open: true,
      completedTopoJobs: [jobOf("mine", "owner", "2026-01-01")],
      lidarBlocks: [{ id: "b-1-2-0a1b2c3d", tier: 1 } as never],
    });
    await vi.waitFor(() => expect(rendered()).toHaveLength(1));
    expect(rendered()[0]!.areas.map((a) => (a as { id: string }).id)).toEqual([
      "mine-area",
      "b-1-2-0a1b2c3d",
    ]);
  });

  // Mutation: drop `!topoJobsLoaded` from the button's busy term, and a render
  // starts before the sharpened areas are known.
  it("waits for the completed jobs before rendering", async () => {
    const props = { pendingExtent: extent, pendingScale: 50000 };
    const { rerender } = render(
      dialog({ open: true, topoJobsLoaded: false, ...props }),
    );
    const makeIt = screen.getByRole("button", { name: "Make it" });
    expect(makeIt.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(makeIt);
    expect(rendered()).toHaveLength(0);

    rerender(dialog({ open: true, topoJobsLoaded: true, ...props }));
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    await vi.waitFor(() => expect(rendered()).toHaveLength(1));
  });

  it("aborts a render when the dialog closes", async () => {
    let signal: AbortSignal | undefined;
    renderGeoPdf.mockImplementation((_i: unknown, opts: RenderOpts) => {
      signal = opts.signal;
      return new Promise(() => {});
    });
    make();
    await vi.waitFor(() => expect(signal).toBeDefined());
    cleanup();
    expect(signal?.aborted).toBe(true);
  });
});

// The tile cache is warmed while the dialog is open, and the warming gives way
// to everything else. Mutations: start it with no wait (the first test); drop
// both the `stopPrefetch` call in handleGenerate and `!generating` from
// `prefetching` (the third); drop the effect's cleanup (the second and fourth).
describe("GeoPdfDialog, warms the tile cache", () => {
  const stop = vi.fn();
  beforeEach(() => {
    stop.mockClear();
    prefetchGeoPdf.mockReturnValue(stop);
  });
  const prefetched = () => prefetchGeoPdf.mock.calls.length;
  const settled = () =>
    vi.waitFor(() => expect(prefetched()).toBeGreaterThan(0), {
      timeout: 4000,
    });

  it("starts once the area has stood still, with the print's own layers", async () => {
    render(dialog({ open: true, pendingExtent: extent, pendingScale: 25000 }));
    await new Promise((r) => setTimeout(r, 300));
    expect(prefetched()).toBe(0);
    await settled();
    const [input] =
      prefetchGeoPdf.mock.calls[prefetchGeoPdf.mock.calls.length - 1]!;
    expect(input.config.extent).toEqual(extent);
    expect(input.config.scale).toBe(25000);
    expect(input.origin).toBe(location.origin);
    // Only what the user may read: no vegetation (presigned) goes in.
    expect(input.vegetationUrls).toEqual([]);
  });

  it("stops and starts over when the area changes", async () => {
    render(dialog({ open: true, pendingExtent: extent, pendingScale: 25000 }));
    await settled();
    fireEvent.click(paper("A3"));
    expect(stop).toHaveBeenCalled();
    await vi.waitFor(() => expect(prefetched()).toBe(2), { timeout: 4000 });
  });

  it("stops before Make it starts the render", async () => {
    render(dialog({ open: true, pendingExtent: extent, pendingScale: 25000 }));
    await settled();
    stop.mockClear();
    renderGeoPdf.mockImplementation(async () => {
      expect(stop).toHaveBeenCalled();
      return okResult;
    });
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    expect(stop).toHaveBeenCalled();
    await vi.waitFor(() => expect(renderGeoPdf).toHaveBeenCalled());
  });

  // Mutation: drop the `cancelled` test in the effect: the prefetch starts
  // after the dialog is gone, with nobody to stop it.
  it("starts nothing if it is cleaned up while the renderer chunk is loading", async () => {
    let load!: () => void;
    const gate = new Promise<void>((r) => (load = r));
    clientGate.wait = gate;
    const { rerender } = render(
      dialog({ open: true, pendingExtent: extent, pendingScale: 25000 }),
    );
    // The effect's timer has fired and is waiting on the chunk.
    await new Promise((r) => setTimeout(r, 1300));
    rerender(dialog({ open: false }));
    load();
    await new Promise((r) => setTimeout(r, 50));
    clientGate.wait = Promise.resolve();
    expect(prefetched()).toBe(0);
  });

  it("stops when the dialog closes", async () => {
    const { rerender } = render(
      dialog({ open: true, pendingExtent: extent, pendingScale: 25000 }),
    );
    await settled();
    rerender(dialog({ open: false }));
    expect(stop).toHaveBeenCalled();
  });
});
