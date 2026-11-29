import { NSW_REGION, setDisplayUnits, SIM_NZ } from "@logjam/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { RegionJob } from "./regionDownloadQueue";
import {
  canPause,
  isJobFinished,
  isJobSettled,
  isJobStalled,
  regionRejectedLine,
  sourceUnavailableLine,
} from "./regionJobStatus";

// (1) A job parked by a provider 403/429 — which nothing auto-resumes, by
// design — must not leave Done disabled on a screen whose only other exits are
// hardware back or Stop (which deletes tiles). (2) Pause is not offered on the
// clip, whose runner ignores it.

const job = (state: RegionJob["state"], taskKind = "tile-pyramid"): RegionJob =>
  ({
    spec: { id: "j", taskKind },
    state,
    progress: {},
  }) as unknown as RegionJob;

describe("the Done gate", () => {
  it("counts finished jobs, either way", () => {
    expect(isJobSettled(job({ kind: "ready", gaps: 0, failed: 0 }))).toBe(true);
    expect(isJobSettled(job({ kind: "failed", code: "unknown" }))).toBe(true);
  });

  it("counts a job nothing will ever resume — the trap", () => {
    expect(
      isJobSettled(job({ kind: "paused", reason: "provider-backoff" })),
    ).toBe(true);
    expect(isJobSettled(job({ kind: "paused", reason: "user" }))).toBe(true);
  });

  it("does NOT count a job that resumes itself", () => {
    // These two come back on their own (foreground, reconnect), so the screen
    // is still telling the truth by holding the user.
    expect(isJobSettled(job({ kind: "paused", reason: "background" }))).toBe(
      false,
    );
    expect(isJobSettled(job({ kind: "paused", reason: "connectivity" }))).toBe(
      false,
    );
    expect(isJobSettled(job({ kind: "queued" }))).toBe(false);
    expect(isJobSettled(job({ kind: "downloading" }))).toBe(false);
  });

  it("keeps a stalled job's own actions on offer", () => {
    // Settled for the gate, NOT finished — the row still shows Resume/Stop.
    const stalled = job({ kind: "paused", reason: "provider-backoff" });
    expect(isJobStalled(stalled)).toBe(true);
    expect(isJobFinished(stalled)).toBe(false);
  });
});

describe("pause", () => {
  it("is offered on a tile pyramid and hidden on a clip", () => {
    expect(canPause(job({ kind: "downloading" }))).toBe(true);
    expect(canPause(job({ kind: "downloading" }, "clip"))).toBe(false);
  });
});

// The server says which of its two refusals this is, in a sentence for the
// user. Mutation: return "Pick an area inside NSW." whatever `detail` holds.
describe("regionRejectedLine", () => {
  it("shows the server's sentence as it is", () => {
    expect(
      regionRejectedLine(
        "That area is too large. Choose one up to 40 km across.",
      ),
    ).toBe("That area is too large. Choose one up to 40 km across.");
  });

  afterEach(() => setDisplayUnits("metric"));

  // Mutation: write "40 km" into the message in place of `formatScaleStep(40_000)`.
  it("gives the clip's limit in the reader's units", () => {
    expect(regionRejectedLine("too-large")).toBe(
      "Pick a smaller area — up to 40 km across.",
    );
    setDisplayUnits("imperial");
    expect(regionRejectedLine("too-large")).toBe(
      "Pick a smaller area — up to 24.9 mi across.",
    );
  });

  it("still reads a job that failed before the sentence was kept", () => {
    expect(regionRejectedLine("too-large")).toMatch(/smaller area/);
    expect(regionRejectedLine("outside-nsw")).toBe("Pick an area inside NSW.");
    expect(regionRejectedLine(undefined)).toBe("Pick an area inside NSW.");
  });

  // Mutation: name `regions[0]` whatever the length, and a build with a second
  // region tells a user in Utah to pick an area inside NSW; or count a region
  // with no heights, and a region with only a vector map is named as covered.
  it("names the region while one has terrain, and no region with several", () => {
    expect(regionRejectedLine("outside-nsw", [NSW_REGION])).toBe(
      "Pick an area inside NSW.",
    );
    expect(regionRejectedLine(undefined, [NSW_REGION, SIM_NZ])).toBe(
      "Pick an area inside a region Logjam covers.",
    );
    expect(
      regionRejectedLine(undefined, [NSW_REGION, { ...SIM_NZ, terrain: {} }]),
    ).toBe("Pick an area inside NSW.");
  });
});

describe("sourceUnavailableLine", () => {
  // Red if an expired sharpened area reads as a server fault: the user would
  // wait for Logjam to fix something only a new save fixes.
  it("tells a sharpened area to be saved again, and any other archive to wait", () => {
    expect(sourceUnavailableLine("sharpened-area")).toMatch(
      /Saving the area again fetches it/,
    );
    expect(sourceUnavailableLine(undefined)).toBe(
      "Logjam couldn't prepare this map right now. Other maps still work.",
    );
  });
});
