import { describe, expect, it } from "vitest";
import type { ScopedCustomFieldDef } from "@logjam/shared";

import { fieldDraftDirty, fieldFormKey, seedDraft } from "./fieldDraft";

const depth: ScopedCustomFieldDef = {
  key: "depth",
  label: "Depth",
  type: "integer",
  ownerId: "user-1",
  placeTypeIds: ["type-cave"],
  tripTypes: [],
  appliesToAllTypes: false,
};

describe("the attribute form's draft", () => {
  // Adding a type, switching the place being added to it, and adding an
  // attribute would leave the attribute on the type the form had on first render.
  // Mutation: one constant key for every new attribute.
  it("starts over when a new attribute is opened from a different place type", () => {
    expect(fieldFormKey(true, null, "type-canyon")).not.toBe(
      fieldFormKey(true, null, "type-cave"),
    );
    expect(seedDraft("place", null, "type-cave").typeIds).toEqual([
      "type-cave",
    ]);
  });

  // Typing a label, cancelling, and opening "Add an attribute" again would leave
  // the abandoned label in the box if both opens shared the same key.
  // Mutation: a key that ignores `open`.
  it("starts over each time the form is opened", () => {
    expect(fieldFormKey(false, null, "type-cave")).not.toBe(
      fieldFormKey(true, null, "type-cave"),
    );
    expect(fieldFormKey(false, null, undefined)).not.toBe(
      fieldFormKey(true, null, undefined),
    );
  });

  it("keeps a draft while the same thing is being edited", () => {
    expect(fieldFormKey(true, null, "type-cave")).toBe(
      fieldFormKey(true, null, "type-cave"),
    );
    expect(fieldFormKey(true, depth, "type-cave")).toBe(
      fieldFormKey(true, depth, "type-canyon"),
    );
    expect(fieldFormKey(true, depth, undefined)).not.toBe(
      fieldFormKey(true, null, undefined),
    );
  });

  it("opens from Settings on every type, and an edit on its own scope", () => {
    expect(seedDraft("place", null, undefined)).toMatchObject({
      appliesToAll: true,
      typeIds: [],
    });
    expect(seedDraft("place", depth, "type-canyon")).toMatchObject({
      label: "Depth",
      appliesToAll: false,
      typeIds: ["type-cave"],
    });
  });

  // A form nobody touched closes without asking; a typed label, a changed type
  // or a scope chip does. Mutation: compare only `label`.
  it("is dirty once anything differs from what it opened with", () => {
    const seed = seedDraft("place", depth, undefined);
    expect(fieldDraftDirty({ ...seed }, seed)).toBe(false);
    expect(fieldDraftDirty({ ...seed, label: "Depths" }, seed)).toBe(true);
    expect(fieldDraftDirty({ ...seed, type: "string" }, seed)).toBe(true);
    expect(fieldDraftDirty({ ...seed, typeIds: [] }, seed)).toBe(true);
  });

  // Mutation: compare `typeIds` in order, or `min` whatever `bounded` is.
  it("is clean when a change would save nothing different", () => {
    const seed = seedDraft(
      "place",
      { ...depth, placeTypeIds: ["a", "b"] },
      undefined,
    );
    expect(fieldDraftDirty({ ...seed, typeIds: ["b", "a"] }, seed)).toBe(false);
    expect(fieldDraftDirty({ ...seed, min: "5" }, seed)).toBe(false);
    expect(fieldDraftDirty({ ...seed, bounded: true, min: "5" }, seed)).toBe(
      true,
    );
  });
});
