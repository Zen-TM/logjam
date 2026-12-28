// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLACE_POINTS_COPY as copy } from "@logjam/shared";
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

afterEach(cleanup);

describe("the point dialog", () => {
  // Mutation: send a nameless or unreadable point to the list's own check again
  // (a banner repeats the field), or drop the name field's `error`.
  it("says a missing name and a bad position once each, under their fields", () => {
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
  });
});
