import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { parseCoordinates } from "@logjam/shared";
import { FieldBeside, NumberField } from "./TextField";

afterEach(cleanup);

const field = (value: string, showError: boolean) => (
  <NumberField
    label="Latitude"
    value={value}
    onChange={() => {}}
    constraints={{ min: -90, max: 90 }}
    showError={showError}
    emptyError="Enter a latitude."
    invalidError="Latitude must be between -90 and 90."
  />
);

describe("NumberField", () => {
  // Mutation: show `emptyError` once the field is touched (a blur, such as a
  // tap on "Select on map", flashes it before any Save).
  it("says an empty field is missing on a Save attempt, never on blur", () => {
    const { rerender } = render(field("", false));
    fireEvent.blur(screen.getByLabelText("Latitude"));
    expect(screen.queryByText("Enter a latitude.")).toBeNull();
    rerender(field("", true));
    expect(screen.getByText("Enter a latitude.")).toBeTruthy();
  });

  // Mutation: drop `invalidError`, and the web says another sentence than
  // Logjam GPS under a bad number.
  it("says the caller's words under a bad number once it is left", () => {
    render(field("95", false));
    expect(screen.queryByText(/must be between/)).toBeNull();
    fireEvent.blur(screen.getByLabelText("Latitude"));
    expect(
      screen.getByText("Latitude must be between -90 and 90."),
    ).toBeTruthy();
  });
});

describe("NumberField coordinate", () => {
  const OVER_SYDNEY = { west: 151, south: -34, east: 151.4, north: -33.6 };
  const coordinateField = (text: string, onPair: (p: unknown) => void) => (
    <NumberField
      label="Latitude"
      value={text}
      onChange={() => {}}
      constraints={{ min: -90, max: 90 }}
      coordinate={{
        axis: "latitude",
        fields: { latitude: text, longitude: "" },
        view: OVER_SYDNEY,
        onPair,
      }}
    />
  );

  // Mutation: drop the blur read (the `enterCoordinate` in `onBlur`), and a
  // typed grid reference stays in the latitude field.
  it("fills both fields from a grid reference when it is left, not as it is typed", () => {
    const pairs: unknown[] = [];
    const { rerender } = render(coordinateField("", (p) => pairs.push(p)));
    const input = screen.getByLabelText("Latitude");
    fireEvent.change(input, { target: { value: "MGA4671" } });
    expect(pairs).toEqual([]);
    rerender(coordinateField("MGA467143", (p) => pairs.push(p)));
    fireEvent.blur(input);
    const want = parseCoordinates("MGA467143", OVER_SYDNEY)!;
    expect(pairs).toEqual([
      {
        latitude: String(Number(want.lat.toFixed(6))),
        longitude: String(Number(want.lon.toFixed(6))),
      },
    ]);
  });
  // Mutation: have the blur write the field's text back (call `onChange`, or
  // `onPair` with unchanged text), and leaving an empty or invalid field
  // clears the plan dialogs' save error and asked-gated errors.
  it("changes nothing when it is left holding no point", () => {
    const calls: unknown[] = [];
    const field = (text: string) => (
      <NumberField
        label="Latitude"
        value={text}
        onChange={(v) => calls.push(v)}
        constraints={{ min: -90, max: 90 }}
        coordinate={{
          axis: "latitude",
          fields: { latitude: text, longitude: "" },
          view: OVER_SYDNEY,
          onPair: (p) => calls.push(p),
        }}
      />
    );
    for (const text of ["", "-33.6", "abc", "GR 12"]) {
      const { unmount } = render(field(text));
      fireEvent.blur(screen.getByLabelText("Latitude"));
      unmount();
    }
    expect(calls).toEqual([]);
  });
});

describe("FieldBeside", () => {
  // Mutation: render the spacer as a real label (or drop it): a screen reader
  // reads an empty label, or the button rides up to the label's line.
  it("keeps the button under an unseen, unread label-height spacer", () => {
    render(
      <FieldBeside>
        <button type="button">Select on map</button>
      </FieldBeside>,
    );
    const button = screen.getByRole("button", { name: "Select on map" });
    const spacer = button.previousElementSibling;
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(spacer?.tagName).toBe("SPAN");
  });
});
