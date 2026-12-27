import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setDisplayUnits } from "@logjam/shared";
import {
  TRIP_DRAFT_MAX_AGE_MS,
  TRIP_DRAFT_MAX_CHARS,
  TRIP_DRAFT_STORAGE_KEY,
  clearTripDraft,
  isTripDraftExpired,
  parseTripDraft,
  readTripDraft,
  serializeTripDraft,
  tripFormFingerprint,
  writeTripDraft,
  type TripDraftForm,
} from "./tripDraft";

const NOW = new Date("2026-07-16T09:00:00.000Z");
const ALICE = "user-alice";
const BOB = "user-bob";

function form(overrides: Partial<TripDraftForm> = {}): TripDraftForm {
  return {
    date: "2026-07-14",
    endDate: "",
    notes: "Cold swims, one hang re-rigged.",
    selectedPlaceIds: ["place-1"],
    displayNameInput: "",
    selectedTypes: ["canyoning"],
    fieldValues: { water: "high" },
    creating: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => setDisplayUnits("metric"));

describe("tripFormFingerprint", () => {
  it("is stable across key insertion order", () => {
    // The guard compares two independently-built objects; if key order leaked
    // into the fingerprint an untouched form would read as dirty.
    const a: TripDraftForm = {
      date: "2026-07-14",
      endDate: "",
      notes: "n",
      selectedPlaceIds: [],
      displayNameInput: "",
      selectedTypes: [],
      fieldValues: {},
      creating: null,
    };
    const b = {
      creating: null,
      fieldValues: {},
      selectedTypes: [],
      displayNameInput: "",
      selectedPlaceIds: [],
      notes: "n",
      date: "2026-07-14",
      endDate: "",
    } as TripDraftForm;
    expect(tripFormFingerprint(a)).toBe(tripFormFingerprint(b));
  });

  it("changes when a field changes", () => {
    expect(tripFormFingerprint(form())).not.toBe(
      tripFormFingerprint(form({ notes: "edited" })),
    );
  });
});

describe("isTripDraftExpired", () => {
  it("keeps a draft inside the window", () => {
    const savedAt = new Date(
      NOW.getTime() - TRIP_DRAFT_MAX_AGE_MS + 1000,
    ).toISOString();
    expect(isTripDraftExpired(savedAt, NOW)).toBe(false);
  });

  it("expires a draft past the window", () => {
    const savedAt = new Date(
      NOW.getTime() - TRIP_DRAFT_MAX_AGE_MS - 1000,
    ).toISOString();
    expect(isTripDraftExpired(savedAt, NOW)).toBe(true);
  });

  it("expires a three-month-old draft", () => {
    expect(isTripDraftExpired("2026-04-16T09:00:00.000Z", NOW)).toBe(true);
  });

  it("treats an unparseable timestamp as expired", () => {
    expect(isTripDraftExpired("last tuesday", NOW)).toBe(true);
  });
});

describe("serializeTripDraft", () => {
  it("round-trips through parseTripDraft", () => {
    const serialized = serializeTripDraft(ALICE, form(), NOW);
    expect(serialized.status).toBe("ok");
    if (serialized.status !== "ok") return;
    const parsed = parseTripDraft(serialized.raw, NOW);
    expect(parsed).not.toBeNull();
    expect(parsed!.form).toEqual(form());
    expect(parsed!.savedAt).toBe(NOW.toISOString());
    expect(parsed!.mode).toBe("create");
  });

  it("round-trips a pending inline place create", () => {
    const withCreate = form({
      creating: { name: "Unnamed", position: "-33.1, 150.2" },
    });
    const serialized = serializeTripDraft(ALICE, withCreate, NOW);
    if (serialized.status !== "ok") throw new Error("expected ok");
    expect(parseTripDraft(serialized.raw, NOW)!.form).toEqual(withCreate);
  });

  it("reports a draft over the size cap instead of storing it", () => {
    const huge = form({ notes: "x".repeat(TRIP_DRAFT_MAX_CHARS + 1) });
    const serialized = serializeTripDraft(ALICE, huge, NOW);
    expect(serialized.status).toBe("too-large");
    if (serialized.status !== "too-large") return;
    expect(serialized.chars).toBeGreaterThan(TRIP_DRAFT_MAX_CHARS);
  });

  it("accepts a draft just under the cap", () => {
    const big = form({ notes: "x".repeat(TRIP_DRAFT_MAX_CHARS - 500) });
    expect(serializeTripDraft(ALICE, big, NOW).status).toBe("ok");
  });
});

describe("parseTripDraft", () => {
  const validRaw = () => {
    const s = serializeTripDraft(ALICE, form(), NOW);
    if (s.status !== "ok") throw new Error("expected ok");
    return s.raw;
  };

  it("returns null for a missing value", () => {
    expect(parseTripDraft(null, NOW)).toBeNull();
  });

  it("returns null for corrupt JSON", () => {
    expect(parseTripDraft("{not json", NOW)).toBeNull();
  });

  it("returns null for a non-object payload", () => {
    expect(parseTripDraft(JSON.stringify("a string"), NOW)).toBeNull();
  });

  // Mutation: drop the ownerId check in parseTripDraft.
  it("returns null for a record with no owner, or an empty one", () => {
    const record = JSON.parse(validRaw());
    delete record.ownerId;
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
    record.ownerId = "";
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("returns null for an expired draft", () => {
    const stale = new Date(NOW.getTime() - TRIP_DRAFT_MAX_AGE_MS - 1);
    const s = serializeTripDraft(ALICE, form(), stale);
    if (s.status !== "ok") throw new Error("expected ok");
    expect(parseTripDraft(s.raw, NOW)).toBeNull();
  });

  it("returns null for a record from another version", () => {
    const record = JSON.parse(validRaw());
    record.version = 1;
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("refuses a draft that is not create-mode", () => {
    // The data-corruption guard: an edit-scoped record must never repopulate
    // the create form (or vice versa).
    const record = JSON.parse(validRaw());
    record.mode = "edit";
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("refuses a record with no mode at all", () => {
    const record = JSON.parse(validRaw());
    delete record.mode;
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it.each([
    ["date", 20260714],
    ["notes", null],
    ["displayNameInput", { a: 1 }],
    ["selectedPlaceIds", "place-1"],
    ["selectedTypes", [1, 2]],
    ["fieldValues", ["water"]],
    ["creating", "yes"],
  ])("returns null when form.%s has the wrong type", (key, value) => {
    const record = JSON.parse(validRaw());
    record.form[key] = value;
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("returns null when the place id array holds non-strings", () => {
    const record = JSON.parse(validRaw());
    record.form.selectedPlaceIds = ["ok", 7];
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("returns null when a pending create is missing a field", () => {
    const record = JSON.parse(validRaw());
    record.form.creating = { name: "Unnamed", latitude: "-33.1" };
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });

  it("returns null when the form is missing entirely", () => {
    const record = JSON.parse(validRaw());
    delete record.form;
    expect(parseTripDraft(JSON.stringify(record), NOW)).toBeNull();
  });
});

describe("storage wrappers", () => {
  it("writes then reads back a draft", () => {
    expect(writeTripDraft(ALICE, form(), NOW)).toEqual({ status: "saved" });
    const draft = readTripDraft(ALICE, NOW);
    expect(draft).not.toBeNull();
    expect(draft!.form).toEqual(form());
  });

  it("does not write a draft over the cap", () => {
    const result = writeTripDraft(
      ALICE,
      form({ notes: "x".repeat(TRIP_DRAFT_MAX_CHARS) }),
      NOW,
    );
    expect(result.status).toBe("too-large");
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("reports a storage write failure rather than swallowing it", () => {
    const quotaError = new Error("QuotaExceededError");
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw quotaError;
    };
    try {
      expect(writeTripDraft(ALICE, form(), NOW)).toEqual({
        status: "failed",
        error: quotaError,
      });
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });

  it("clears an expired draft on read instead of re-reading it every open", () => {
    const stale = new Date(NOW.getTime() - TRIP_DRAFT_MAX_AGE_MS - 1);
    writeTripDraft(ALICE, form(), stale);
    expect(readTripDraft(ALICE, NOW)).toBeNull();
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("clears a corrupt draft on read", () => {
    localStorage.setItem(TRIP_DRAFT_STORAGE_KEY, "{not json");
    expect(readTripDraft(ALICE, NOW)).toBeNull();
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("returns null when nothing is stored, leaving storage alone", () => {
    expect(readTripDraft(ALICE, NOW)).toBeNull();
  });

  // Mutation: drop the `ownerId` comparison in readTripDraft (keep `parsed ===
  // null`) and only this test goes red; drop the clearTripDraft() on a
  // mismatch and its removal assert does.
  it("does not offer another user's draft, and removes it", () => {
    writeTripDraft(ALICE, form(), NOW);
    expect(readTripDraft(BOB, NOW)).toBeNull();
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("offers the owner's draft, and keeps it", () => {
    writeTripDraft(ALICE, form(), NOW);
    expect(readTripDraft(ALICE, NOW)?.form).toEqual(form());
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).not.toBeNull();
  });

  // Mutation: this goes red only with BOTH the parseTripDraft ownerId check
  // and the readTripDraft comparison dropped; either one alone still drops the
  // record. parseTripDraft's own check is pinned in its describe block.
  it("drops a draft with no owner, as written before owners were recorded", () => {
    writeTripDraft(ALICE, form(), NOW);
    const record = JSON.parse(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)!);
    delete record.ownerId;
    localStorage.setItem(TRIP_DRAFT_STORAGE_KEY, JSON.stringify(record));
    expect(readTripDraft(ALICE, NOW)).toBeNull();
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("clearTripDraft removes the key", () => {
    writeTripDraft(ALICE, form(), NOW);
    clearTripDraft();
    expect(localStorage.getItem(TRIP_DRAFT_STORAGE_KEY)).toBeNull();
  });
});

describe("a draft typed in other units", () => {
  const longForm = () =>
    form({ fieldValues: { water: "high", longest_abseil: "100" } });
  const stored = (units: "metric" | "imperial") => {
    setDisplayUnits(units);
    const written = serializeTripDraft(ALICE, longForm(), NOW);
    if (written.status !== "ok") throw new Error("expected ok");
    return written.raw;
  };

  // Mutation: drop the `typedIn === units` filter in `parseTripDraft`, and 100
  // feet is restored into a field that reads metres.
  it("loses its length text and keeps the rest", () => {
    const raw = stored("imperial");
    expect(parseTripDraft(raw, NOW, "imperial")!.form.fieldValues).toEqual({
      water: "high",
      longest_abseil: "100",
    });
    expect(parseTripDraft(raw, NOW, "metric")!.form.fieldValues).toEqual({
      water: "high",
    });
    expect(
      parseTripDraft(stored("metric"), NOW, "imperial")!.form.fieldValues,
    ).toEqual({
      water: "high",
    });
  });

  // Mutation: read a record with no `units` as the current units, and a draft
  // saved before the field existed keeps its text in feet.
  it("reads a record from before the units were written as metric", () => {
    const raw = JSON.parse(stored("metric")) as Record<string, unknown>;
    delete raw.units;
    const old = JSON.stringify(raw);
    expect(parseTripDraft(old, NOW, "metric")!.form.fieldValues).toEqual({
      water: "high",
      longest_abseil: "100",
    });
    expect(parseTripDraft(old, NOW, "imperial")!.form.fieldValues).toEqual({
      water: "high",
    });
  });

  // Mutation: write the draft without its units (`serializeTripDraft`).
  it("is written with the units it was typed in, and read in the units now", () => {
    setDisplayUnits("imperial");
    expect(writeTripDraft(ALICE, longForm(), NOW).status).toBe("saved");
    expect(readTripDraft(ALICE, NOW)!.form.fieldValues.longest_abseil).toBe(
      "100",
    );
    setDisplayUnits("metric");
    expect(
      readTripDraft(ALICE, NOW)!.form.fieldValues.longest_abseil,
    ).toBeUndefined();
  });
});

describe("a draft's end date", () => {
  // Mutation: leave `endDate` out of tripFormFingerprint, or default it to ""
  // whatever the record holds; this goes red.
  it("is kept, and a draft from before there was one still restores", () => {
    expect(tripFormFingerprint(form({ endDate: "2026-07-15" }))).not.toBe(
      tripFormFingerprint(form()),
    );
    const written = serializeTripDraft(
      ALICE,
      form({ endDate: "2026-07-15" }),
      NOW,
    );
    if (written.status !== "ok") throw new Error("not serialised");
    expect(parseTripDraft(written.raw, NOW)?.form.endDate).toBe("2026-07-15");
    const old = JSON.parse(written.raw);
    delete old.form.endDate;
    expect(parseTripDraft(JSON.stringify(old), NOW)?.form.endDate).toBe("");
  });
});
