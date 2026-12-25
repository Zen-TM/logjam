import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SYSTEM_PLACE_TYPE_IDS,
  type TripPlanItem,
  type TripPlanPlace,
} from "@logjam/shared";
import { patchPlanItem } from "../../plansApi";
import PlanAddCopyDialog from "./PlanAddCopyDialog";
import PlanDetailsDialog from "./PlanDetailsDialog";
import PlanItemEditDialog from "./PlanItemEditDialog";
import PlanPlacePage from "./PlanPlacePage";
import type { TPlace } from "../../placeUtils";

const toast = { done: vi.fn(), error: vi.fn() };
vi.mock("../feedback/ToastProvider", () => ({ useToast: () => toast }));
vi.mock("../../plansApi", () => ({
  patchPlanItem: vi.fn(async () => undefined),
  addPlanItem: vi.fn(),
}));

// jsdom has no modal dialogs, layout or popovers.
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const place = {
  kind: "place",
  id: "pl1",
  name: "Claustral",
  altNames: ["The Claustral"],
  latitude: -33.5,
  longitude: 150.25,
  elevation: 640,
  placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
  notes: "Exit left at the pool.",
  fieldValues: { v_grade: 3 },
  addedBy: null,
  media: [],
} as unknown as TripPlanPlace;

describe("a plan's place on Logjam Web", () => {
  // Mutation: leave notes out of PlanPlacePage, and what a member typed in
  // a plan's place is saved but visible nowhere.
  it("shows its notes, other names, position and attributes", () => {
    render(<PlanPlacePage place={place} onBack={() => {}} />);
    expect(screen.getByText("Exit left at the pool.")).toBeTruthy();
    expect(screen.getByText(/The Claustral/)).toBeTruthy();
    expect(screen.getByText("Grade")).toBeTruthy();
    expect(screen.getByText("v3")).toBeTruthy();
    expect(screen.queryByText("V grade")).toBeNull();
  });

  // Mutation: draw the notes as a raw paragraph again, and Markdown a member
  // typed shows as typed.
  it("draws its notes as Markdown", () => {
    const { container } = render(
      <PlanPlacePage
        place={{ ...place, notes: "**a**" } as TripPlanPlace}
        onBack={() => {}}
      />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("a");
  });

  // Mutation: leave foreignFields out of PlanPlacePage or the edit dialog, and
  // the adder's set-aside attributes sit in the payload with nothing showing
  // them; or the type name, and a custom type reads as a Marker.
  it("shows its type's name and its set-aside attributes, read-only", () => {
    const withSetAside = {
      ...place,
      typeName: "Swimming hole",
      typeIconKey: "waves",
      foreignFields: [
        { key: "depth", label: "Depth", type: "string", value: "deep" },
      ],
    } as unknown as TripPlanPlace;
    render(<PlanPlacePage place={withSetAside} onBack={() => {}} />);
    expect(screen.getByText(/Swimming hole/)).toBeTruthy();
    expect(screen.getByText("Depth")).toBeTruthy();
    expect(screen.getByText("deep")).toBeTruthy();
    cleanup();
    render(
      <PlanItemEditDialog
        pointPick={{ onPickPoint: () => {}, picking: false }}
        planId="p1"
        opened={withSetAside as TripPlanItem}
        item={withSetAside as TripPlanItem}
        onSaved={() => {}}
        onStale={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Depth")).toBeTruthy();
    expect(screen.queryByLabelText("Depth")).toBeNull();
  });

  // Mutation: send the position, or the notes, though unchanged, and an edit
  // of one 409s over another member's edit of the other.
  it("edits its details, each compared with what is stored", async () => {
    render(
      <PlanItemEditDialog
        pointPick={{ onPickPoint: () => {}, picking: false }}
        planId="p1"
        opened={place as TripPlanItem}
        item={place as TripPlanItem}
        onSaved={() => {}}
        onStale={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Also known as"), {
      target: { value: "The Claustral, Claustral Canyon" },
    });
    fireEvent.change(screen.getByLabelText(/^Elevation/), {
      target: { value: "700" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchPlanItem).toHaveBeenCalled());
    expect(patchPlanItem).toHaveBeenCalledWith("p1", "place", "pl1", {
      altNames: {
        from: ["The Claustral"],
        to: ["The Claustral", "Claustral Canyon"],
      },
      elevation: { from: 640, to: 700 },
    });
  });
});

describe("re-picking a plan place on the map", () => {
  // Mutation: drop the button from PlanPlaceFields, or keep the dialog open
  // while picking, so it covers the map it asks to be clicked.
  it("hides the form, takes the point and saves it", async () => {
    let picked: ((lat: number, lng: number) => void) | undefined;
    const onPickPoint = vi.fn((onPicked) => {
      picked = onPicked;
    });
    const dialog = (picking: boolean) => (
      <PlanItemEditDialog
        planId="p1"
        opened={place as TripPlanItem}
        item={place as TripPlanItem}
        pointPick={{ onPickPoint, picking }}
        onSaved={() => {}}
        onStale={() => {}}
        onClose={() => {}}
      />
    );
    const { rerender } = render(dialog(false));
    fireEvent.click(screen.getByRole("button", { name: "Select on map" }));
    rerender(dialog(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => picked!(-33.6, 150.3));
    rerender(dialog(false));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchPlanItem).toHaveBeenCalled());
    expect(patchPlanItem).toHaveBeenCalledWith("p1", "place", "pl1", {
      position: {
        from: { latitude: -33.5, longitude: 150.25 },
        to: { latitude: -33.6, longitude: 150.3 },
      },
    });
  });
});

describe("Select on map while saving", () => {
  // Mutation: drop `disabled={busy}`, and a pick started mid-save is left
  // running when the save closes the form.
  it("is off until the save answers", async () => {
    vi.mocked(patchPlanItem).mockReturnValueOnce(new Promise(() => {}));
    render(
      <PlanItemEditDialog
        planId="p1"
        opened={place as TripPlanItem}
        item={place as TripPlanItem}
        pointPick={{ onPickPoint: () => {}, picking: false }}
        onSaved={() => {}}
        onStale={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText(/^Elevation/), {
      target: { value: "700" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchPlanItem).toHaveBeenCalled());
    const pick = screen.getByRole("button", { name: /Select on map/ });
    expect(
      pick.getAttribute("aria-disabled") ??
        String(pick.hasAttribute("disabled")),
    ).toBe("true");
  });
});

describe("a plan's dates in one calendar", () => {
  // Mutation: let the second click start over, and a range can never end.
  it("the first click starts, the second ends", async () => {
    const onSubmit = vi.fn(async () => undefined);
    render(<PlanDetailsDialog open onSubmit={onSubmit} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/Name/), {
      target: { value: "Trip" },
    });
    const month = screen.getByText(/\d{4}$/).textContent;
    expect(month).toBeTruthy();
    const days = screen.getAllByRole("button", { pressed: false });
    const pick = (n: number) =>
      fireEvent.click(days.find((b) => b.textContent === String(n))!);
    pick(10);
    pick(12);
    expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Make plan" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const [values] = onSubmit.mock.calls[0] as unknown as [
      { startDate: string; endDate: string },
    ];
    expect(values.startDate.slice(8)).toBe("10");
    expect(values.endDate.slice(8)).toBe("12");
  });
});

describe("adding places and ways", () => {
  // Mutation: filter nothing, and a long list has no way to find one place.
  it("narrows the list by name", () => {
    const mine = (id: string, name: string) => ({ id, name }) as TPlace;
    render(
      <PlanAddCopyDialog
        planId="p1"
        plan={{ places: [], routes: [], files: [] }}
        places={[mine("a", "Claustral"), mine("b", "Ranon")]}
        routes={[]}
        files={[]}
        user={null}
        onAdded={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search by name" }),
      {
        target: { value: "ran" },
      },
    );
    expect(screen.queryByRole("checkbox", { name: "Claustral" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Ranon" })).toBeTruthy();
  });
});
