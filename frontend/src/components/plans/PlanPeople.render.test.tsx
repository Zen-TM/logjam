import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TripPlanView } from "@logjam/shared";
import { blockUser } from "../../placeUtils";
import PlanPeople from "./PlanPeople";

const noPicking = {
  selectable: [],
  selectedIds: [],
  selecting: false,
  toggle: () => {},
};

vi.mock("../feedback/ToastProvider", () => ({
  useToast: () => ({ done: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  blockUser: vi.fn(),
}));

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};

afterEach(cleanup);

const plan = (myRole: "leader" | "member") =>
  ({
    id: "p1",
    name: "Wollangambe trip",
    myRole,
    archivedAt: null,
    startDate: null,
    endDate: null,
    members: [
      { user: { id: "me", username: "ana" }, status: "active", role: myRole },
      {
        user: { id: "u1", username: "mira" },
        status: "active",
        role: "leader",
      },
    ],
    forms: [],
    places: [],
    routes: [],
    files: [],
  }) as unknown as TripPlanView;

describe("blocking someone from a plan's People", () => {
  // Mutation: block on the first press, or pass `left` the wrong way round: a
  // member stays on a plan they are out of, or a leader is sent away.
  it.each([
    ["member", true],
    ["leader", false],
  ] as const)("asks first, and a %s hears left: %s", async (role, left) => {
    vi.mocked(blockUser)
      .mockReset()
      .mockResolvedValue(undefined as never);
    const onBlocked = vi.fn();
    render(
      <PlanPeople
        picking={noPicking}
        plan={plan(role)}
        myUserId="me"
        onChanged={() => {}}
        onInvite={() => {}}
        onBlocked={onBlocked}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "mira" }));
    fireEvent.click(await screen.findByRole("button", { name: "Block" }));
    expect(blockUser).not.toHaveBeenCalled();
    expect(screen.getByText("Block mira?")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Block" });
    fireEvent.click(buttons[buttons.length - 1]);
    await vi.waitFor(() => expect(onBlocked).toHaveBeenCalledWith(left));
    expect(blockUser).toHaveBeenCalledWith("u1");
  });
});
