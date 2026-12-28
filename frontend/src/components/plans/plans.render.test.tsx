import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  act,
  within,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import {
  MAP_POINT,
  planAddVerbLabel,
  PLAN_ITEM_ADD,
  PLAN_ITEM_ADD_VERBS,
  TRIP_PLAN_MAX_FORMS,
  MAX_PLACES_PER_TRIP,
  TRIP_PLACES_CAP_SENTENCE,
  todayDateKey,
  TRIP_PLAN_FORMS,
  tripPlanRequiredSummary,
  tripPlanTripLogPlacesLine,
  TRIP_PLAN_INVITE,
  TRIP_PLAN_ROLE_ABOUT,
  TRIP_PLAN_JOIN,
  TRIP_PLAN_PAGE,
  tripPlanVisibilityChangedSentence,
  tripPlanInPlanNow,
  TRIP_PLANS_LIST,
  type TripPlanFormView,
  type TripPlanItem,
  SYSTEM_PLACE_TYPE_IDS,
  type TripPlanPlace,
  type TripPlanView,
} from "@logjam/shared";

import {
  addPlanItem,
  archivePlan,
  deleteForm,
  inviteMember,
  patchPlanItem,
  savePlanItem,
  previewInviteLink,
  setMemberRole,
} from "../../plansApi";
import { planInvite } from "../../pendingInvite";
import { ApiError } from "../../errors/ApiError";
import PlanDetailPanel from "./PlanDetailPanel";
import PlanDetailsDialog from "./PlanDetailsDialog";
import PlanInviteLinkDialog from "./PlanInviteLinkDialog";
import PlanJoinDialog from "./PlanJoinDialog";
import PlanInvitePage from "./PlanInvitePage";
import { approveMember } from "../../plansApi";
import PlanPeople from "./PlanPeople";
import PlanPlacePage from "./PlanPlacePage";
import PlanSectionDialog from "./PlanSectionDialog";
import PlanFormPage from "./PlanFormPage";
import PlanAnswerDialog, { PlanFormFields } from "./PlanAnswerDialog";
import PlanFormBuilderDialog from "./PlanFormBuilderDialog";
import PlanItemEditDialog from "./PlanItemEditDialog";
import PlanAddCopyDialog from "./PlanAddCopyDialog";
import PlanNewPlaceDialog from "./PlanNewPlaceDialog";
import PlanTripLogPlacesDialog from "./PlanTripLogPlacesDialog";
import type { TPlace } from "../../placeUtils";

const noPicking = {
  selectable: [],
  selectedIds: [],
  selecting: false,
  toggle: () => {},
};
const toast = { done: vi.fn(), error: vi.fn() };
vi.mock("../feedback/ToastProvider", () => ({ useToast: () => toast }));

const plan: TripPlanView = {
  id: "p1",
  name: "Wollangambe trip",
  startDate: "2026-11-07",
  endDate: "2026-11-08",
  tripTypes: [],
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  createdBy: null,
  myRole: "leader",
  sections: [],
  members: [
    {
      user: { id: "u1", username: "alice" },
      role: "leader",
      status: "active",
    } as TripPlanView["members"][number],
    {
      user: { id: "u2", username: "bob" },
      role: "member",
      status: "active",
    } as TripPlanView["members"][number],
  ],
  places: [],
  routes: [],
  files: [],
  forms: [],
};

vi.mock("../../plansApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plansApi")>()),
  usePlan: () => ({
    view: plan,
    error: null,
    refetch: vi.fn(),
    setView: vi.fn(),
  }),
  archivePlan: vi.fn(),
  deleteForm: vi.fn(async () => {}),
  addPlanItem: vi.fn(),
  patchPlanItem: vi.fn(async () => ({})),
  savePlanItem: vi.fn(),
  inviteMember: vi.fn(),
  setMemberRole: vi.fn(async () => {}),
  approveMember: vi.fn(async () => ({})),
  getInviteLinks: vi.fn(async () => []),
  previewInviteLink: vi.fn(),
  getLeaderForms: vi.fn(async () => []),
}));
vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  useElevationProfile: () => ({ profile: null, loading: false, error: null }),
  getFriends: async () => [
    { id: "u2", username: "bob", friendshipId: "f1" },
    { id: "u5", username: "erin", friendshipId: "f2" },
    { id: "u6", username: "frank", friendshipId: "f3" },
  ],
  searchUsers: async () => ({
    data: [
      { id: "u3", username: "carol" },
      { id: "u4", username: "dave" },
    ],
    total: 2,
  }),
}));

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};
// Nor layout: the page's view rail measures and scrolls itself.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
// Nor the Popover API, and a closed `popover` counts as unrendered there, so
// showing one drops the attribute.
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Edit plan over someone else's change", () => {
  // Mutation: drop `setValues(next.values)` in PlanDetailsDialog, and the
  // save sends the opened dates back over the other member's.
  it("sends only the user's own field after the plan was fetched again", async () => {
    const onSubmit = vi.fn(async () => {});
    const view = (
      shown: TripPlanView, // the plan as the panel now has it
    ) => (
      <PlanDetailsDialog
        open
        plan={shown}
        onSubmit={onSubmit}
        onClose={() => {}}
      />
    );
    const { rerender } = render(view(plan));
    fireEvent.change(
      screen.getByRole("textbox", { name: TRIP_PLANS_LIST.copy.name }),
      { target: { value: "Wollangambe" } },
    );
    const theirs = { ...plan, name: "Wolly", startDate: "2026-11-06" };
    rerender(view(theirs));
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLANS_LIST.copy.save }),
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(expect.anything(), {
      name: { from: "Wolly", to: "Wollangambe" },
    });
    // The note is under the name only: the dates were theirs alone.
    expect(
      screen.getAllByText(TRIP_PLAN_PAGE.copy.inPlanNow, { exact: false }),
    ).toHaveLength(1);
  });

  // Mutation: compare `values` with what the form opened with in `dirty`,
  // and closing a form the user never touched asks to discard changes.
  it("closes at once when only someone else changed the plan", () => {
    const onClose = vi.fn();
    const view = (shown: TripPlanView) => (
      <PlanDetailsDialog
        open
        plan={shown}
        onSubmit={async () => {}}
        onClose={onClose}
      />
    );
    const { rerender } = render(view(plan));
    rerender(view({ ...plan, name: "Wolly" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("a section deleted while its form is open", () => {
  // Mutation: decide add or edit by whether the section is still found, and
  // Save makes the deleted section again with the typed text.
  it("is refused, never made again", () => {
    const onSubmit = vi.fn(async () => {});
    render(
      <PlanSectionDialog
        open
        sectionId="s1"
        onSubmit={onSubmit}
        onStale={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.sectionSave }),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(TRIP_PLAN_PAGE.copy.sectionGone)).toBeTruthy();
  });
});

/** A plan's page on `plan`, App's props stubbed; `overrides` win. */
function renderPanel(
  overrides: Partial<ComponentProps<typeof PlanDetailPanel>> = {},
) {
  return render(
    <PlanDetailPanel
      pickingPoint={false}
      view={plan}
      error={null}
      refetch={() => {}}
      own={{ places: [], routes: [], files: [] }}
      currentUser={null}
      onOwnChanged={() => {}}
      onOpenItem={() => {}}
      onPickPoint={() => {}}
      onDrawRoute={() => {}}
      onBack={() => {}}
      onPlansChanged={() => {}}
      onBlocked={() => {}}
      onStartTripLog={() => {}}
      myUserId="u1"
      {...overrides}
    />,
  );
}

describe("selecting several things in a plan", () => {
  const forms = ["Gear", "Cars", "Food"].map((title) => ({
    id: title,
    title,
    visibleTo: "members",
    questions: [],
    myAnswer: null,
    answers: [],
  })) as unknown as TripPlanView["forms"];
  const tick = (name: string) =>
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` }));

  // Mutation: leave every row picked after a run, and a retry repeats what
  // already went through.
  it("deletes the ticked forms after one confirm, keeping a failure ticked", async () => {
    vi.mocked(deleteForm).mockImplementation(async (_plan, id) => {
      if (id === "Cars") throw new Error("nope");
    });
    renderPanel({ initialView: "forms", view: { ...plan, forms } });
    tick("Gear");
    tick("Cars");
    // The bar stands where the view rail was.
    expect(screen.queryByRole("radio", { name: /Write-up/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteForm).not.toHaveBeenCalled();
    const dialog = screen.getByText("Delete 2 forms?").closest("dialog")!;
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(deleteForm).mock.calls.map(([, id]) => id)).toEqual([
      "Gear",
      "Cars",
    ]);
    expect(screen.getByText("1 selected")).toBeTruthy();
  });

  // Mutation: give every row a checkbox, and a leader can pick themselves, or
  // a member a row the API refuses them.
  it("gives a checkbox only to rows a bulk verb can act on", () => {
    renderPanel({ initialView: "people" });
    expect(screen.getByRole("checkbox", { name: "Select bob" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Select alice" })).toBeNull();
    cleanup();
    renderPanel({
      initialView: "forms",
      view: { ...plan, myRole: "member", forms },
    });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  // Mutation: keep `inStep` out of the selectable rows, and Escape on a
  // form's page clears a selection behind it instead of going back.
  it("leaves Escape to a form's page opened over a selection", () => {
    renderPanel({ initialView: "forms", view: { ...plan, forms } });
    tick("Gear");
    fireEvent.click(screen.getByRole("button", { name: /^Cars/ }));
    fireEvent.keyDown(screen.getAllByRole("button")[0], { key: "Escape" });
    expect(screen.getByText("1 selected")).toBeTruthy();
  });
});

describe("a plan item pressed on the map", () => {
  // Mutation: ignore `viewRequest`, and a press on the plan's pin or line
  // leaves the plan's page as it was.
  it("opens its page from whichever view is up, and hands the request back", () => {
    const onViewRequestConsumed = vi.fn();
    const onOpenItem = vi.fn();
    renderPanel({
      initialView: "people",
      view: {
        ...plan,
        routes: [
          {
            kind: "route",
            id: "r1",
            addedBy: null,
            placeId: null,
            name: "Exit track",
            color: "#000",
            points: [
              [150, -33],
              [150.01, -33],
            ],
            anchors: null,
          },
        ],
      } as typeof plan,
      viewRequest: { kind: "route", id: "r1" },
      onViewRequestConsumed,
      onOpenItem,
    });
    expect(screen.getByRole("heading", { name: "Exit track" })).toBeTruthy();
    expect(onViewRequestConsumed).toHaveBeenCalled();
    expect(onOpenItem).toHaveBeenCalled();
  });
});

describe("a way's page inside the plan", () => {
  const view = {
    ...plan,
    places: [
      {
        kind: "place",
        id: "pl1",
        addedBy: null,
        name: "Linked canyon",
        altNames: [],
        latitude: -33,
        longitude: 150,
        elevation: null,
        notes: null,
        fieldValues: {},
        setAside: [],
        media: [],
        placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      },
    ],
    routes: [
      {
        kind: "route",
        id: "r1",
        addedBy: null,
        placeId: "pl1",
        name: "Exit track",
        color: "#000",
        points: [
          [150, -33],
          [150.01, -33],
        ],
        anchors: null,
      },
    ],
  } as unknown as typeof plan;
  const heading = (name: string) => screen.queryByRole("heading", { name });
  const press = (name: RegExp) =>
    fireEvent.click(screen.getByRole("button", { name }));

  // Mutation: open only a place from its row, fit the map per caller (the
  // linked place's row goes without), or drop `from`, and Back lands on the
  // plan.
  it("opens from its row, fits the map to what opens, and takes Back from its place", () => {
    const onOpenItem = vi.fn();
    const onViewingChange = vi.fn();
    renderPanel({ initialView: "items", view, onOpenItem, onViewingChange });
    press(/^Exit track/);
    expect(heading("Exit track")).toBeTruthy();
    expect(onOpenItem).toHaveBeenLastCalledWith(view.routes[0]);
    press(/^Linked canyon/);
    expect(heading("Linked canyon")).toBeTruthy();
    expect(onOpenItem).toHaveBeenLastCalledWith(view.places[0]);
    expect(onViewingChange).toHaveBeenLastCalledWith({
      kind: "place",
      id: "pl1",
      from: { kind: "route", id: "r1" },
    });
    press(new RegExp(`^${TRIP_PLAN_PAGE.copy.back}`));
    expect(heading("Exit track")).toBeTruthy();
  });

  // Mutation: start from no page whatever `initialViewing` says, and Back from
  // the user's own pin lands on the plan instead of the page left.
  it("comes back to the page that was open, without moving the map", () => {
    const onOpenItem = vi.fn();
    renderPanel({
      view,
      initialViewing: { kind: "route", id: "r1" },
      onOpenItem,
    });
    expect(heading("Exit track")).toBeTruthy();
    expect(onOpenItem).not.toHaveBeenCalled();
  });
});

describe("the plan's page after a failed write", () => {
  // Mutation: refetch the list after any archive, and one failure is said
  // twice: the archive's toast, then the list's.
  it("leaves the list alone when Archive fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(archivePlan).mockRejectedValue(new Error("offline"));
    const onPlansChanged = vi.fn();
    renderPanel({ onPlansChanged });
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.actions }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onPlansChanged).not.toHaveBeenCalled();
  });
});

const contacts: TripPlanFormView = {
  id: "f1",
  title: "Safety contacts",
  preset: null,
  questions: [{ id: "name", kind: "text", label: "Name", required: true }],
  visibleTo: "leaders",
  position: 0,
  updatedAt: "2026-10-01T00:00:00.000Z",
  myAnswer: null,
  answers: [
    {
      user: { id: "u3", username: "carol" },
      answers: { name: "Dee" },
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
};

describe("a form's page, for a leader", () => {
  // Mutation: keep active members only in PlanFormPage, and a leader lets
  // carol in without seeing what she answered.
  it("shows the answers of someone asking to join, marked so", () => {
    render(
      <PlanFormPage
        form={contacts}
        role={plan.myRole}
        archived={false}
        tally={[]}
        members={[
          ...plan.members,
          {
            user: { id: "u3", username: "carol" },
            role: "member",
            status: "requested",
          } as TripPlanView["members"][number],
        ]}
        onBack={() => {}}
        onAnswer={() => {}}
        onVerb={() => {}}
      />,
    );
    const asking = screen.getByRole("region", {
      name: TRIP_PLAN_FORMS.copy.asking,
    });
    expect(asking.textContent).toContain("carol");
    expect(asking.textContent).toContain("Dee");
    expect(
      screen.getByRole("region", { name: TRIP_PLAN_FORMS.copy.answers })
        .textContent,
    ).not.toContain("carol");
  });
});

describe("Edit form over another leader's save", () => {
  // Mutation: drop the notes in PlanFormBuilderDialog, and the leader's Save
  // replaces a change they were never shown.
  it("says what the form now holds where the leader's edit stands over it", () => {
    const view = (shown: TripPlanFormView) => (
      <PlanFormBuilderDialog
        open
        planId="p1"
        form={shown}
        onSubmit={async () => {}}
        onStale={() => {}}
        onClose={() => {}}
      />
    );
    const { rerender } = render(view(contacts));
    fireEvent.change(
      screen.getByRole("textbox", { name: TRIP_PLAN_FORMS.copy.title }),
      { target: { value: "Contacts" } },
    );
    fireEvent.change(screen.getByRole("textbox", { name: /Question 1/ }), {
      target: { value: "Who to call" },
    });
    rerender(
      view({
        ...contacts,
        title: "Emergency contacts",
        questions: [{ ...contacts.questions[0], label: "Contact" }],
        updatedAt: "2026-10-02T00:00:00.000Z",
      }),
    );
    expect(
      screen.getByText(tripPlanInPlanNow("Emergency contacts")),
    ).toBeTruthy();
    expect(
      screen.getByText(TRIP_PLAN_FORMS.copy.questionsChanged),
    ).toBeTruthy();
  });
});

describe("answering a form's chip and tick-box questions", () => {
  const question = (kind: "choice" | "multiChoice") =>
    ({
      id: "q1",
      kind,
      label: "Wetsuit size",
      required: true,
      options: [
        { id: "a", label: "S" },
        { id: "b", label: "M" },
      ],
    }) as never;

  // Mutation: drop `named` from the choice question's FieldGroup, and a screen
  // reader hears the question as a group and again as the radio group.
  it("names a choice question once", () => {
    render(
      <PlanFormFields
        form={{ ...contacts, questions: [question("choice")] }}
        draft={{}}
        onChange={() => {}}
      />,
    );
    expect(
      screen.getAllByRole("radiogroup", { name: "Wetsuit size" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("group", { name: /Wetsuit size/ })).toBeNull();
    // The star is still shown to the eye.
    expect(screen.getByText("Wetsuit size *")).toBeTruthy();
  });

  // Mutation: draw the multiple-choice question without its fieldset, and its
  // tick boxes have no group name.
  it("names a multiple-choice question by its legend", () => {
    render(
      <PlanFormFields
        form={{ ...contacts, questions: [question("multiChoice")] }}
        draft={{}}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole("group", { name: "Wetsuit size *" })).toBeTruthy();
  });
});

describe("a question's hint", () => {
  // Mutation: drop `hintAbove` from one kind of question in PlanAnswerDialog
  // (or draw `FieldGroup`'s hint after its controls), and that question shows
  // its hint under the answer while the others show it under the question.
  it.each([
    ["text", "textbox"],
    ["longText", "textbox"],
    ["number", "textbox"],
    ["choice", "radio"],
    ["multiChoice", "checkbox"],
  ] as const)("sits between a %s question and its controls", (kind, role) => {
    render(
      <PlanFormFields
        form={{
          ...contacts,
          questions: [
            {
              id: "q1",
              kind,
              label: "Wetsuit size",
              required: false,
              help: "Your usual size",
              options: [{ id: "a", label: "S" }],
            } as never,
          ],
        }}
        draft={{}}
        onChange={() => {}}
      />,
    );
    const control = screen.getAllByRole(role)[0];
    const hint = screen.getByText("Your usual size");
    expect(
      hint.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("a plan's page ends its views with their add buttons", () => {
  const section = { id: "s1", title: "Gear", body: "", position: 0 } as never;
  const place = {
    kind: "place",
    id: "pl1",
    name: "Claustral",
    altNames: [],
    latitude: -33.5,
    longitude: 150.25,
    elevation: null,
    placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
    notes: null,
    fieldValues: {},
    addedBy: null,
    media: [],
  } as unknown as TripPlanPlace;

  // Mutation: drop the `<ListEnd>` under the write-up's sections, and a plan
  // with sections has its add only in the hero's menu.
  it("ends the write-up with Add a write-up section, still in the menu", () => {
    renderPanel({ view: { ...plan, sections: [section] } });
    expect(
      screen.getAllByRole("button", { name: planAddVerbLabel("section") }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(
      screen.getByRole("menuitem", { name: planAddVerbLabel("section") }),
    ).toBeTruthy();
  });

  /** The Map view's one add button's menu. */
  const itemAddMenu = () => {
    fireEvent.click(screen.getByRole("button", { name: PLAN_ITEM_ADD.label }));
    return within(screen.getByRole("menu", { name: PLAN_ITEM_ADD.label }));
  };

  // Mutation: drop the `<ListEnd>` under the map's rows, and a plan with
  // places has no add at the end of them.
  it("ends the Map with the one Add a place or way button", () => {
    renderPanel({ view: { ...plan, places: [place] } });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    // The row, not the empty state: the add under it is what is being checked.
    expect(screen.getByRole("button", { name: "Claustral" })).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: PLAN_ITEM_ADD.label }),
    ).toHaveLength(1);
    // The ways to make one are its menu, not buttons of their own.
    for (const id of PLAN_ITEM_ADD_VERBS)
      expect(
        screen.queryByRole("button", { name: planAddVerbLabel(id) }),
      ).toBeNull();
  });

  // Mutation: leave one verb out of the menu, or let the empty state draw its
  // own buttons, and a plan with nothing in it has no way to copy, make, draw
  // or import from its own page.
  it("offers copy, make, draw and import under the button, empty or not", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    expect(
      screen.getAllByRole("button", { name: PLAN_ITEM_ADD.label }),
    ).toHaveLength(1);
    const menu = itemAddMenu();
    for (const id of PLAN_ITEM_ADD_VERBS)
      expect(
        menu.getByRole("menuitem", { name: planAddVerbLabel(id) }),
      ).toBeTruthy();
  });

  // Mutation: send both collection verbs to the Places tab, and "one of your
  // ways" opens on the places.
  it("opens the collection dialog on the tab its menu item names", () => {
    renderPanel({
      own: {
        places: [{ id: "a", name: "Claustral" } as TPlace],
        routes: [],
        files: [],
      },
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    fireEvent.click(
      itemAddMenu().getByRole("menuitem", {
        name: planAddVerbLabel("copyWay"),
      }),
    );
    expect(
      screen.getByRole("radio", { name: /^Ways/ }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  // Mutation: send the pick to the account's own place form, or skip the
  // type, and the place lands in the wrong place.
  it("makes a place in the plan at the point picked on the map", async () => {
    vi.mocked(addPlanItem).mockResolvedValueOnce({ item: {} as TripPlanItem });
    const onPickPoint = vi.fn();
    renderPanel({ onPickPoint });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    fireEvent.click(
      itemAddMenu().getByRole("menuitem", {
        name: planAddVerbLabel("newPlace"),
      }),
    );
    expect(onPickPoint).toHaveBeenCalledTimes(1);
    act(() => onPickPoint.mock.calls[0]![0](-33.5, 150.25));
    fireEvent.change(screen.getByLabelText(/^Name/), {
      target: { value: "Water drop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(addPlanItem).toHaveBeenCalledWith("p1", {
        kind: "place",
        new: expect.objectContaining({
          placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
          name: "Water drop",
          latitude: -33.5,
          longitude: 150.25,
        }),
      }),
    );
  });

  // Mutation: drop the placeDetailsInvalid guard from submit, and a position
  // that does not read is sent for the API to refuse.
  it("sends nothing while the place's details are invalid", () => {
    vi.mocked(addPlanItem).mockClear();
    render(
      <PlanNewPlaceDialog
        pointPick={{ onPickPoint: () => {}, picking: false }}
        planId="p1"
        at={{ latitude: -33.5, longitude: 150.25 }}
        onSaved={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText(/^Name/), {
      target: { value: "Water drop" },
    });
    fireEvent.change(screen.getByLabelText(/^Position/), {
      target: { value: "-33.5, 999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(addPlanItem).not.toHaveBeenCalled();
  });

  // Mutation: draw on the account (no onDrawRoute call), and the route is
  // made where the plan can't see it.
  it("hands the map to the route tool for this plan", () => {
    const onDrawRoute = vi.fn();
    renderPanel({ onDrawRoute });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    fireEvent.click(
      itemAddMenu().getByRole("menuitem", { name: planAddVerbLabel("route") }),
    );
    expect(onDrawRoute).toHaveBeenCalledWith(plan);
  });

  // Mutation: drop the `<ListEnd>` under the forms, and a plan with forms has
  // its add only in the hero's menu.
  it("ends the Forms with Add a form", () => {
    renderPanel({ view: { ...plan, forms: [contacts] } });
    fireEvent.click(screen.getByRole("radio", { name: /^Forms/ }));
    expect(
      screen.getAllByRole("button", { name: planAddVerbLabel("form") }),
    ).toHaveLength(1);
  });

  // A member's adds are the five that put a place or way in the plan, so the
  // hero is the Add menu and the Map ends with the one button.
  it("gives a member the Add menu in the hero and the one button at the Map's end", () => {
    renderPanel({ view: { ...plan, myRole: "member", places: [place] } });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    // The row, not the empty state: the add under it is what is being checked.
    expect(screen.getByRole("button", { name: "Claustral" })).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: PLAN_ITEM_ADD.label }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const hero = within(screen.getByRole("menu", { name: "Add to this plan" }));
    for (const id of PLAN_ITEM_ADD_VERBS)
      expect(
        hero.getByRole("menuitem", { name: planAddVerbLabel(id) }),
      ).toBeTruthy();
  });

  // Mutation: draw the end button without the role check, and a member is
  // offered a section the API refuses.
  it("leaves a member without the write-up's add", () => {
    renderPanel({ view: { ...plan, myRole: "member", sections: [section] } });
    expect(
      screen.queryByRole("button", { name: planAddVerbLabel("section") }),
    ).toBeNull();
  });

  // Mutation: draw the Map's end button on an archived plan, and a finished
  // plan takes new places.
  it("leaves an archived plan's Map without the add", () => {
    renderPanel({
      view: {
        ...plan,
        archivedAt: "2026-10-02T00:00:00.000Z",
        places: [place],
      },
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    expect(screen.getByRole("button", { name: "Claustral" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: PLAN_ITEM_ADD.label }),
    ).toBeNull();
  });

  // Mutation: drop `!archived` from the empty state's condition, and an
  // archived plan's empty Map invites an add it won't take.
  it("leaves an archived plan's empty Map without the invitation to add", () => {
    renderPanel({
      view: { ...plan, archivedAt: "2026-10-02T00:00:00.000Z", places: [] },
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    expect(screen.queryByText(TRIP_PLAN_PAGE.copy.itemsEmpty)).toBeNull();
  });

  // Mutation: drop `disabledReason` from the form entry, and the API refuses
  // the 21st form.
  it("stops offering Add a form at the cap", () => {
    const forms = Array.from({ length: TRIP_PLAN_MAX_FORMS }, (_, i) => ({
      ...contacts,
      id: `f${i}`,
    }));
    renderPanel({ view: { ...plan, myRole: "leader", forms } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const add = screen.getByRole("menuitem", {
      name: new RegExp(planAddVerbLabel("form")),
    });
    expect(
      (add as HTMLButtonElement).disabled ||
        add.getAttribute("aria-disabled") === "true",
    ).toBe(true);
  });
});

describe("answering a form whose audience changes", () => {
  // Mutation: drop the sentence, and the answer goes to a wider audience than
  // the person read.
  it("says who sees the answers changed, before Send", () => {
    const view = (shown: TripPlanFormView) => (
      <PlanAnswerDialog
        open
        form={shown}
        onSubmit={async () => {}}
        onStale={() => {}}
        onClose={() => {}}
      />
    );
    const { rerender } = render(view(contacts));
    expect(screen.queryByText(tripPlanVisibilityChangedSentence())).toBeNull();
    rerender(
      view({
        ...contacts,
        visibleTo: "members",
        updatedAt: "2026-10-02T00:00:00.000Z",
      }),
    );
    expect(screen.getByText(tripPlanVisibilityChangedSentence())).toBeTruthy();
  });
});

describe("Invite people offers friends", () => {
  // Mutation: draw only the username search, and a friend accepted a minute
  // ago cannot be found without knowing their exact username.
  it("lists friends before anything is typed, and narrows them", async () => {
    render(
      <PlanInvitePage plan={plan} onBack={() => {}} onInvited={() => {}} />,
    );
    expect(await screen.findByText("erin")).toBeTruthy();
    expect(screen.getByText("frank")).toBeTruthy();
    // bob is in the plan already: a pill, not an Invite.
    expect(screen.getByText(TRIP_PLAN_INVITE.copy.inPlan)).toBeTruthy();
    fireEvent.change(
      screen.getByRole("searchbox", {
        name: TRIP_PLAN_INVITE.copy.searchField,
      }),
      { target: { value: "er" } },
    );
    expect(screen.queryByText("frank")).toBeNull();
    expect(screen.getByText("erin")).toBeTruthy();
  });

  // Mutation: delete a role's sentence from the screen.
  it("says what each role can do", async () => {
    render(
      <PlanInvitePage plan={plan} onBack={() => {}} onInvited={() => {}} />,
    );
    for (const about of Object.values(TRIP_PLAN_ROLE_ABOUT))
      expect(await screen.findByText(about)).toBeTruthy();
  });
});

describe("Invite people after a refused invite", () => {
  // Mutation: drop the quiet refetch in the catch, and a person someone
  // else just invited keeps an Invite button that fails on every press.
  it("fetches the plan again, quietly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(inviteMember).mockRejectedValue(new Error("409"));
    const onInvited = vi.fn();
    render(
      <PlanInvitePage plan={plan} onBack={() => {}} onInvited={onInvited} />,
    );
    fireEvent.change(
      screen.getByRole("searchbox", {
        name: TRIP_PLAN_INVITE.copy.searchField,
      }),
      { target: { value: "car" } },
    );
    const [carol] = await screen.findAllByRole("button", {
      name: TRIP_PLAN_INVITE.copy.inviteSend,
    });
    fireEvent.click(carol);
    await waitFor(() =>
      expect(onInvited).toHaveBeenCalledWith({ quiet: true }),
    );
    expect(toast.error).toHaveBeenCalled();
  });

  // Mutation: one busy slot cleared by whichever write ends first, and
  // carol's Invite is live again while hers is still on its way.
  it("keeps one invite busy while another finishes", async () => {
    let send!: () => void;
    vi.mocked(inviteMember)
      .mockImplementationOnce(
        () => new Promise((done) => (send = () => done(undefined as never))),
      )
      .mockResolvedValueOnce(undefined as never);
    render(
      <PlanInvitePage plan={plan} onBack={() => {}} onInvited={() => {}} />,
    );
    fireEvent.change(
      screen.getByRole("searchbox", {
        name: TRIP_PLAN_INVITE.copy.searchField,
      }),
      { target: { value: "car" } },
    );
    const [carol, dave] = await screen.findAllByRole("button", {
      name: TRIP_PLAN_INVITE.copy.inviteSend,
    });
    fireEvent.click(carol);
    fireEvent.click(dave);
    await waitFor(() => expect(toast.done).toHaveBeenCalled());
    await waitFor(() => expect(dave.getAttribute("aria-busy")).toBeNull());
    expect(carol.getAttribute("aria-busy")).toBe("true");
    send();
    await waitFor(() => expect(carol.getAttribute("aria-busy")).toBeNull());
  });
});

describe("someone asking to join", () => {
  // Mutation: put the buttons back in a footer, or label them by their
  // glyph: the row loses its Accept / Decline on the name's own line.
  it("is accepted or declined by labelled buttons on their own row", () => {
    const asking = {
      ...plan,
      members: [
        ...plan.members,
        {
          user: {
            id: "u9",
            username: "a-very-long-username-that-must-ellipsise",
          },
          role: "member",
          status: "requested",
        } as TripPlanView["members"][number],
      ],
    };
    render(
      <PlanPeople
        picking={noPicking}
        plan={asking}
        myUserId="u1"
        onChanged={() => {}}
        onInvite={() => {}}
        onBlocked={() => {}}
      />,
    );
    expect(screen.queryByText("See answers")).toBeNull();
    const letIn = screen.getByRole("button", { name: "Accept" });
    expect(letIn.closest('[class*="footer"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    fireEvent.click(letIn);
    expect(approveMember).toHaveBeenCalledWith(asking.id, "u9");
  });
});

describe("pressing a person", () => {
  // The sheet lists unanswered forms only before the plan ends, and the
  // fixture's ends 2026-11-08: pin today inside it, or this goes red with the
  // calendar.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 1));
  });
  afterEach(() => vi.useRealTimers());

  // Mutation: drop the row's onOpen, or the leader-only unanswered list, and
  // the sheet never opens or names no form.
  it("opens their sheet with unanswered forms and verbs", () => {
    const withForm = {
      ...plan,
      forms: [
        { id: "f1", title: "Gear check", myAnswer: null, answers: [] },
      ] as unknown as TripPlanView["forms"],
    };
    render(
      <PlanPeople
        picking={noPicking}
        plan={withForm}
        myUserId="u1"
        onChanged={() => {}}
        onInvite={() => {}}
        onBlocked={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "bob" }));
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).toContain("Gear check");
    expect(sheet.textContent).toContain("Remove from plan");
  });
});

describe("a leader stepping down on their own row", () => {
  // Mutation: run a self role change at once in PlanPeople, and one tap
  // makes alice a member with no way back by herself.
  it("asks first, naming who can make them a leader again", async () => {
    const twoLeaders = {
      ...plan,
      members: plan.members.map((member) => ({
        ...member,
        role: "leader" as const,
      })),
    };
    render(
      <PlanPeople
        picking={noPicking}
        plan={twoLeaders}
        myUserId="u1"
        onChanged={() => {}}
        onInvite={() => {}}
        onBlocked={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actions for alice" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Make a member/ }));
    expect(setMemberRole).not.toHaveBeenCalled();
    expect(screen.getByText(/The leader bob can\./)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Make yourself a member" }),
    );
    await waitFor(() =>
      expect(setMemberRole).toHaveBeenCalledWith("p1", "u1", "member"),
    );
  });
});

describe("a plan link opened by someone already invited", () => {
  // Mutation: send an invited preview on to the join dialog, and they are
  // told "Ask to join" but redeeming joins them at once, with no Decline.
  it("opens the plan's preview, with no Ask to join", async () => {
    vi.mocked(previewInviteLink).mockResolvedValue({
      planId: "p1",
      name: "Wollangambe trip",
      startDate: null,
      endDate: null,
      leader: { id: "u1", username: "alice" },
      membership: "invited",
    } as never);
    window.history.replaceState({}, "", `/#plan-invite=${"c".repeat(43)}`);
    planInvite.capture();
    const onOpenPlan = vi.fn();
    render(
      <PlanInviteLinkDialog
        enabled
        onOpenPlan={onOpenPlan}
        onShowPlans={() => {}}
      />,
    );
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith("p1", true));
    expect(screen.queryByText(TRIP_PLAN_JOIN.copy.askToJoin)).toBeNull();
  });
});

describe("joining a plan", () => {
  // Mutation: render a form's fields in PlanJoinDialog again, and joining
  // waits on answers the plan no longer requires.
  it("asks for nothing but the press", async () => {
    const onJoin = vi.fn(async () => {});
    render(
      <PlanJoinDialog
        plan={{
          name: "Wollangambe trip",
          startDate: null,
          endDate: null,
          person: "alice",
        }}
        onJoin={onJoin}
        onClose={() => {}}
      />,
    );
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_JOIN.copy.askToJoin }),
    );
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith());
  });
});

describe("the forms to answer", () => {
  const unanswered: TripPlanView = {
    ...plan,
    myRole: "member",
    startDate: todayDateKey(),
    endDate: null,
    forms: [{ ...contacts, answers: [] }],
  };

  // Mutation: drop the card from the `notices` section, and a member is never
  // told a form is waiting.
  it("shows a member the card, warning in the last week, and opens the form", () => {
    renderPanel({ view: unanswered, myUserId: "u2" });
    const card = screen
      .getByText("1 form to answer")
      .closest("[data-accent-edge]");
    expect(card?.getAttribute("data-accent-edge")).toBe("warning");
    fireEvent.click(screen.getByRole("button", { name: contacts.title }));
    expect(screen.getByRole("dialog", { name: contacts.title })).toBeTruthy();
  });

  // Mutation: derive the pill from `!form.myAnswer` alone, and a finished trip
  // keeps warning on every form while the card is gone.
  it("owes nothing once the trip is over: no card, no pill", () => {
    renderPanel({
      view: { ...unanswered, startDate: "2000-01-01", endDate: "2000-01-02" },
      myUserId: "u2",
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Forms/ }));
    expect(screen.queryByText("1 form to answer")).toBeNull();
    expect(screen.queryByText("Not answered")).toBeNull();
  });

  it("is calm far ahead", () => {
    renderPanel({
      view: { ...unanswered, startDate: "2099-01-01" },
      myUserId: "u2",
    });
    expect(
      screen
        .getByText("1 form to answer")
        .closest("[data-accent-edge]")
        ?.getAttribute("data-accent-edge"),
    ).toBe("false");
  });

  // Mutation: derive the pill from tripPlanFormsToAnswer, which is empty for a
  // leader, and the author of an unanswered form loses its pill.
  it("keeps the pill on a leader's unanswered form, with no card and no count", () => {
    renderPanel({ view: { ...unanswered, myRole: "leader" }, myUserId: "u1" });
    expect(screen.queryByText("1 form to answer")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Forms/ }));
    expect(screen.getByText("Not answered")).toBeTruthy();
  });

  // Mutation: pass `tally={[]}` from the panel, and a leader never sees who
  // is missing.
  it("tells a leader how many answered, on the form's page", () => {
    renderPanel({ view: { ...unanswered, myRole: "leader" }, myUserId: "u1" });
    fireEvent.click(screen.getByRole("radio", { name: /^Forms/ }));
    expect(screen.getByText(/0 of 2 answered/)).toBeTruthy();
    // The row stays a row; the missing names are on the form's page.
    expect(screen.queryByText(/Not answered yet/)).toBeNull();
    fireEvent.click(screen.getAllByText(contacts.title)[0]);
    expect(screen.getByText(/Not answered yet/)).toBeTruthy();
  });
});

describe("an item's edit over someone else's change", () => {
  // Mutation: drop the `adoptTheirs` step in PlanItemEditDialog, and the save
  // sends the opened name back over the one another member just wrote.
  it("sends only the user's own field, compared with what is stored", async () => {
    const stored = {
      kind: "place",
      id: "pl1",
      name: "Wollangambe",
      notes: "",
      altNames: [],
      latitude: -33.5,
      longitude: 150.25,
      elevation: null,
      placeTypeId: "marker",
      fieldValues: {},
    } as unknown as TripPlanItem;
    const view = (now: TripPlanItem) => (
      <PlanItemEditDialog
        pointPick={{ onPickPoint: () => {}, picking: false }}
        planId="p1"
        opened={stored}
        item={now}
        onSaved={() => {}}
        onStale={() => {}}
        onClose={() => {}}
      />
    );
    const { rerender } = render(view(stored));
    fireEvent.change(
      screen.getByRole("textbox", { name: TRIP_PLAN_PAGE.copy.itemNotes }),
      { target: { value: "Exit left." } },
    );
    rerender(view({ ...stored, name: "Wolly" } as TripPlanItem));
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.sectionSave }),
    );
    await waitFor(() => expect(patchPlanItem).toHaveBeenCalled());
    expect(patchPlanItem).toHaveBeenCalledWith("p1", "place", "pl1", {
      notes: { from: "", to: "Exit left." },
    });
  });
});
describe("an item's edit refused", () => {
  const way = {
    kind: "route",
    id: "r1",
    name: "Walk in",
  } as TripPlanItem;
  const view = (onStale = () => {}) => (
    <PlanItemEditDialog
      pointPick={{ onPickPoint: () => {}, picking: false }}
      planId="p1"
      opened={way}
      item={way}
      onSaved={() => {}}
      onStale={onStale}
      onClose={() => {}}
    />
  );

  // Mutation: drop the route check, and a blank way name reaches the API,
  // which answers with a fault the user didn't make.
  it("checks a way's name before it is sent", () => {
    render(view());
    fireEvent.change(
      screen.getByRole("textbox", { name: TRIP_PLAN_PAGE.copy.itemName }),
      { target: { value: "  " } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.sectionSave }),
    );
    expect(screen.getByText("Name is required")).toBeTruthy();
    expect(patchPlanItem).not.toHaveBeenCalled();
  });

  // Mutation: refetch on a 409 only, and an item deleted meanwhile says
  // "Couldn't find that." on every Save, never that it went.
  it("fetches the plan again when the item went", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(patchPlanItem).mockRejectedValueOnce(
      new ApiError(404, "/plans/p1/items/route/r1", "PATCH"),
    );
    const onStale = vi.fn();
    render(view(onStale));
    fireEvent.change(
      screen.getByRole("textbox", { name: TRIP_PLAN_PAGE.copy.itemName }),
      { target: { value: "Walk out" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.sectionSave }),
    );
    await waitFor(() => expect(onStale).toHaveBeenCalled());
  });
});

describe("Add a place or way stopped halfway", () => {
  // Mutation: drop `onAdded` from the partial failure, and the copy that
  // landed is missing from the plan until something else refetches it.
  it("says what landed and why it stopped, and shows what landed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(addPlanItem)
      .mockResolvedValueOnce({ item: {} as TripPlanItem })
      .mockRejectedValueOnce(new Error("offline"));
    const onAdded = vi.fn();
    const mine = (id: string, name: string) => ({ id, name }) as TPlace;
    render(
      <PlanAddCopyDialog
        planId="p1"
        plan={{ places: [], routes: [], files: [] }}
        places={[mine("a", "Claustral"), mine("b", "Ranon")]}
        routes={[]}
        files={[]}
        user={null}
        onAdded={onAdded}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Claustral" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ranon" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add 2 places or ways" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `Added 1 of 2. ${TRIP_PLAN_PAGE.copy.addCopyFailed}`,
      ),
    );
    expect(onAdded).toHaveBeenCalled();
  });
});

describe("Picking several things to add to a plan", () => {
  // Mutations: drop `event.shiftKey` from the row's `onOpen`, and the row
  // between stays clear; move Ctrl+A back onto the form, and from the title
  // the last row does.
  it("takes a shift-click range and Ctrl+A, as the help line says", () => {
    const mine = (id: string, name: string) => ({ id, name }) as TPlace;
    render(
      <PlanAddCopyDialog
        planId="p1"
        plan={{ places: [], routes: [], files: [] }}
        places={[
          mine("a", "Claustral"),
          mine("b", "Ranon"),
          mine("c", "Thunder"),
          mine("d", "Whungee"),
        ]}
        routes={[]}
        files={[]}
        user={null}
        onAdded={() => {}}
        onClose={() => {}}
      />,
    );
    const ticked = () => screen.queryAllByRole("checkbox", { checked: true });
    const claustral = screen.getByRole("checkbox", { name: "Claustral" });
    fireEvent.click(claustral);
    // The card's body, not its tile: most of the row.
    fireEvent.click(screen.getByRole("button", { name: "Thunder" }), {
      shiftKey: true,
    });
    expect(ticked()).toHaveLength(3);
    // Where focus is when the dialog opens.
    fireEvent.keyDown(screen.getByRole("heading"), {
      key: "a",
      ctrlKey: true,
    });
    expect(ticked()).toHaveLength(4);
  });
});

describe("Start a trip log from a plan", () => {
  const place = (id: string, name: string, latitude: number) =>
    ({
      kind: "place",
      id,
      name,
      latitude,
      longitude: 150,
      placeTypeId: "canyon",
      media: [],
    }) as unknown as TripPlanPlace;
  const mine = (id: string, name: string, latitude: number) =>
    ({
      id,
      name,
      latitude,
      longitude: 150,
      placeTypeId: "waterfall",
    }) as unknown as TPlace;

  // Mutations: save a copy of each pick first (savePlanItem is called, and the
  // user's places gain a duplicate); link the plan place's id; list a place
  // the caller doesn't have.
  it("lists and links only places the caller already has, saving nothing", () => {
    vi.mocked(savePlanItem).mockClear();
    const onDone = vi.fn();
    render(
      <PlanTripLogPlacesDialog
        places={[place("a", "Claustral", -33), place("b", "Ranon", -34)]}
        own={[mine("mine-a", "Claustral", -33)]}
        onDone={onDone}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(tripPlanTripLogPlacesLine(1, 2))).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Ranon" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Claustral" }));
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.tripLogNext }),
    );
    expect(onDone).toHaveBeenCalledWith(["mine-a"], ["waterfall"]);
    expect(savePlanItem).not.toHaveBeenCalled();
  });

  it("says so, with nothing to pick, when none match", () => {
    render(
      <PlanTripLogPlacesDialog
        places={[place("a", "Claustral", -33)]}
        own={[]}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(tripPlanTripLogPlacesLine(0, 1))).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });
});

describe("Start a trip log with many places", () => {
  // Mutation: drop `disabled`, and the cap is only an error after the tick.
  it("dims the unticked places at the cap", () => {
    const cap = MAX_PLACES_PER_TRIP;
    const places = Array.from(
      { length: cap + 1 },
      (_, i) =>
        ({
          kind: "place",
          id: `p${i}`,
          name: `Place ${i}`,
          latitude: i,
          longitude: 150,
          placeTypeId: "canyon",
          media: [],
        }) as unknown as TripPlanPlace,
    );
    render(
      <PlanTripLogPlacesDialog
        places={places}
        own={places.map(
          (p) => ({ ...p, id: `mine-${p.id}` }) as unknown as TPlace,
        )}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );
    for (let i = 0; i < cap; i++)
      fireEvent.click(screen.getByRole("checkbox", { name: `Place ${i}` }));
    expect(
      (
        screen.getByRole("checkbox", {
          name: `Place ${cap}`,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByText(TRIP_PLACES_CAP_SENTENCE)).toBeTruthy();
    // Ticks a whole cap of rows one by one: slow on a busy runner.
  }, 30_000);
});

describe("a new form's first step", () => {
  // Mutation: compare a new form against nothing, and Cancel on a form
  // nobody touched asks "Discard this form?".
  it("closes without asking when nothing was typed, and goes back to the chooser", async () => {
    const onClose = vi.fn();
    render(
      <PlanFormBuilderDialog
        open
        planId="p1"
        onSubmit={async () => {}}
        onStale={() => {}}
        onClose={onClose}
      />,
    );
    fireEvent.click(await screen.findByText(TRIP_PLAN_FORMS.copy.blank));
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_FORMS.copy.chooseBack }),
    );
    expect(screen.getByText(TRIP_PLAN_FORMS.copy.blank)).toBeTruthy();
    fireEvent.click(screen.getByText(TRIP_PLAN_FORMS.copy.blank));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("adding what is already in the plan", () => {
  // Mutation: drop the in-plan check, and the same place can be added twice.
  it("marks it and does not offer a tick", () => {
    const mine = {
      id: "a",
      name: "Claustral",
      latitude: -33.5,
      longitude: 150.2,
    } as TPlace;
    render(
      <PlanAddCopyDialog
        planId="p1"
        plan={{
          places: [
            { name: "Claustral", latitude: -33.5, longitude: 150.2 },
          ] as never,
          routes: [],
          files: [],
        }}
        places={[mine]}
        routes={[]}
        files={[]}
        user={null}
        onAdded={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("In the plan")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Claustral" })).toBeNull();
  });
});

describe("sending an answer with a required question empty", () => {
  // Mutation: put the sentence back in the bottom banner only, and nothing
  // marks which question is owed.
  it("says it under that question, and sends nothing", () => {
    const onSubmit = vi.fn(async () => {});
    render(
      <PlanAnswerDialog
        open
        form={contacts}
        onSubmit={onSubmit}
        onStale={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PLAN_FORMS.copy.save }),
    );
    const field = screen.getByRole("textbox", { name: /^Name/ });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(TRIP_PLAN_FORMS.copy.required)).toBeTruthy();
    expect(screen.getByText(tripPlanRequiredSummary(1))).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("Escape on a step inside the plan's page", () => {
  // Mutation: drop `useEscape` in PlanDetailPanel, and Escape on a form's page
  // does nothing while its back arrow works.
  it("goes back from a form's page", () => {
    renderPanel({ view: { ...plan, forms: [contacts] } });
    fireEvent.click(screen.getByRole("radio", { name: /^Forms/ }));
    fireEvent.click(screen.getByRole("button", { name: contacts.title }));
    expect(
      screen.getByRole("button", { name: TRIP_PLAN_FORMS.copy.back }),
    ).toBeTruthy();
    fireEvent.keyDown(
      screen.getByRole("button", { name: TRIP_PLAN_FORMS.copy.back }),
      { key: "Escape" },
    );
    expect(
      screen.queryByRole("region", { name: TRIP_PLAN_FORMS.copy.answers }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: contacts.title })).toBeTruthy();
  });

  // Mutation: drop `openPlacePage`'s focus move, and the clicked row unmounts
  // with focus on <body>, where Escape is not heard.
  it("moves focus to a place page's back arrow, so Escape is heard there", async () => {
    const claustral = {
      kind: "place",
      id: "pl1",
      name: "Claustral",
      altNames: [],
      latitude: -33.5,
      longitude: 150.25,
      elevation: null,
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      notes: null,
      fieldValues: {},
      addedBy: null,
      media: [],
    } as unknown as TripPlanPlace;
    renderPanel({ view: { ...plan, places: [claustral] } });
    fireEvent.click(screen.getByRole("radio", { name: /^Map/ }));
    fireEvent.click(screen.getByRole("button", { name: "Claustral" }));
    const back = screen.getByRole("button", { name: TRIP_PLAN_PAGE.copy.back });
    await waitFor(() => expect(document.activeElement).toBe(back));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Claustral" })).toBeTruthy();
  });
});

describe("a form's answers table on a narrow panel", () => {
  const longLabel = "What size wetsuit do you wear in cold water, and why?";
  const wide: TripPlanFormView = {
    ...contacts,
    questions: [
      { id: "a", kind: "text", label: longLabel, required: false },
      { id: "b", kind: "text", label: "Car", required: false },
    ],
    answers: [
      {
        user: { id: "u2", username: "bob" },
        answers: { a: "Large, because the water is cold", b: "Subaru" },
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    ],
  };
  const renderTable = () =>
    render(
      <PlanFormPage
        form={wide}
        role={plan.myRole}
        archived={false}
        tally={[]}
        members={plan.members}
        onBack={() => {}}
        onAnswer={() => {}}
        onVerb={() => {}}
      />,
    );

  // Mutation: drop the clamp from `.cellButton`, or the fixed `.table` layout,
  // and 12-line headers return at 340px.
  it("clamps a header and a cell at two lines in fixed-width columns", () => {
    const css = readFileSync(
      join(process.cwd(), "src/ui/DataTable.module.css"),
      "utf8",
    );
    expect(/\.cell\s*\{[^}]*-webkit-line-clamp:\s*2/.test(css)).toBe(true);
    expect(/\.table\s*\{[^}]*table-layout:\s*fixed/.test(css)).toBe(true);
    expect(/\.table th:first-child\s*\{[^}]*position:\s*sticky/.test(css)).toBe(
      true,
    );
  });

  // Mutation: render the header as plain text and a pressed header says nothing.
  it("says a header whole when pressed, in a semantic table", () => {
    renderTable();
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: longLabel }));
    expect(screen.getByRole("dialog", { name: longLabel })).toBeTruthy();
  });

  // Mutation: render the cell as plain text and a pressed cell says nothing.
  it("says a cell whole, naming the person and the question", () => {
    renderTable();
    fireEvent.click(
      screen.getByRole("button", { name: "Large, because the water is cold" }),
    );
    expect(
      screen.getByRole("dialog", { name: `bob · ${longLabel}` }),
    ).toBeTruthy();
  });
});

describe("a plan place's coordinates", () => {
  // Mutation: copy from a separate button again, or stop wiring `onCopy`, and
  // pressing the coordinates writes nothing.
  it("copy where they are pressed, with the place page's sentence", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const place = {
      kind: "place",
      name: "Claustral",
      altNames: [],
      latitude: -33.71234,
      longitude: 150.31188,
      elevation: 412,
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      typeName: null,
      typeIconKey: null,
      notes: null,
      fieldValues: {},
      foreignFields: null,
      media: [],
    } as unknown as TripPlanPlace;
    render(<PlanPlacePage place={place} onBack={() => {}} />);
    fireEvent.click(
      screen.getByRole("button", { name: /^Coordinates: .*\. Copy$/ }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("-33.71234, 150.31188"),
    );
    expect(toast.done).toHaveBeenCalledWith("Coordinates copied.");
    vi.unstubAllGlobals();
  });

  // Mutation: draw the coordinates stat alone in place of `positionFacts`,
  // and the plan place page has no grid reference to press.
  it("give the grid reference under them, which copies too", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const place = {
      kind: "place",
      name: "Claustral",
      altNames: [],
      latitude: -33.71234,
      longitude: 150.31188,
      elevation: 412,
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      typeName: null,
      typeIconKey: null,
      notes: null,
      fieldValues: {},
      foreignFields: null,
      media: [],
    } as unknown as TripPlanPlace;
    render(<PlanPlacePage place={place} onBack={() => {}} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Grid reference: MGA 56 \d{6} \d{7}\. Copy$/,
      }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringMatching(/^MGA 56 \d{6} \d{7}$/),
      ),
    );
    expect(toast.done).toHaveBeenCalledWith(MAP_POINT.copy.gridReferenceCopied);
    vi.unstubAllGlobals();
  });
});
