// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLACE_FORM,
  PLACE_POINTS_COPY as copy,
  parsePlacePoints,
  positionMessage,
  readPosition,
} from "@logjam/shared";
import PlacePointsSection from "./PlacePointsSection";

vi.mock("../../../placeUtils", () => ({
  updatePlace: vi.fn(),
  getPlaceDetail: vi.fn(),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({}) }));

HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

const ID = "a0000000-0000-4000-8000-000000000001";

afterEach(cleanup);

describe("the point dialog", () => {
  // Mutation: send a nameless or unreadable point to the list's own check again
  // (a banner repeats the field), or drop the name field's `error`.
  it("says a missing name and a bad position once each, under their fields", async () => {
    render(
      <PlacePointsSection
        place={{ id: "p" }}
        hue="#000000"
        editing={{
          onSaved: () => {},
          onPickCoords: () => {},
          pickingCoords: false,
          onCancelPickCoords: () => {},
          mapView: null,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: copy.add }));
    fireEvent.click(screen.getByRole("button", { name: copy.addSubmit }));
    expect(screen.getAllByText(copy.nameMissing)).toHaveLength(1);
    expect(
      screen
        .getByRole("textbox", { name: copy.name })
        .getAttribute("aria-invalid"),
    ).toBe("true");

    fireEvent.change(screen.getByRole("textbox", { name: copy.name }), {
      target: { value: "Abseil 1" },
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: PLACE_FORM.copy.position }),
      { target: { value: "nowhere" } },
    );
    // The list's check answers a tick later.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: copy.addSubmit }));
    });
    const read = readPosition("nowhere", null);
    if (!("error" in read)) throw new Error("premise: the text reads");
    expect(screen.getAllByText(positionMessage(read.error))).toHaveLength(1);
    // The list's own refusal, which the form's banner would show on top.
    const listCheck = parsePlacePoints([
      { id: ID, name: "Abseil 1", latitude: NaN, longitude: NaN, note: "" },
    ]);
    if (!("error" in listCheck))
      throw new Error("premise: the list accepts it");
    expect(screen.queryByText(listCheck.error)).toBeNull();
  });
});
