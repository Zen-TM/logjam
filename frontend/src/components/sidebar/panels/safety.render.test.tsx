import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOCKED_PEOPLE, NSW_REGION, REPORT } from "@logjam/shared";

import {
  blockUser,
  getBlockedUsers,
  reportUser,
  unblockUser,
} from "../../../placeUtils";
import ReportDialog from "../../dialogs/ReportDialog";
import BlockedPeopleList from "./BlockedPeopleList";
import FriendsPanel from "./FriendsPanel";

const toast = { done: vi.fn(), error: vi.fn() };
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => toast }));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  reportUser: vi.fn(async () => {}),
  blockUser: vi.fn(async () => ({})),
  unblockUser: vi.fn(async () => {}),
  getBlockedUsers: vi.fn(async () => [
    { id: "b1", username: "bob", blockedAt: "2026-12-18T00:00:00.000Z" },
  ]),
  getFriendInvites: vi.fn(async () => []),
}));

Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};
// jsdom has no Popover API, which the actions menu opens with.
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

describe("reporting a person", () => {
  // Mutation: drop `item` from the request, and a report about a shared place
  // reaches support as a report about the person alone.
  it("sends the person, the one item and the note, and says thanks", async () => {
    const onClose = vi.fn();
    render(
      <ReportDialog
        target={{
          userId: "b1",
          username: "bob",
          item: { type: "place", id: "p1" },
        }}
        onClose={onClose}
      />,
    );
    fireEvent.change(screen.getByLabelText(REPORT.noteLabel), {
      target: { value: "  rude  " },
    });
    fireEvent.click(screen.getByRole("button", { name: REPORT.send }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(reportUser).toHaveBeenCalledWith({
      userId: "b1",
      item: { type: "place", id: "p1" },
      note: "rude",
    });
    expect(toast.done).toHaveBeenCalledWith(REPORT.thanks);
  });

  // Mutation: pass `onClose` instead of `requestClose` to the Cancel button
  // in ReportDialog.tsx, and a typed note is thrown away without asking.
  it("asks before Cancel throws a typed note away", async () => {
    const onClose = vi.fn();
    render(
      <ReportDialog
        target={{ userId: "b1", username: "bob" }}
        onClose={onClose}
      />,
    );
    fireEvent.change(screen.getByLabelText(REPORT.noteLabel), {
      target: { value: "rude" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Discard this report?")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  // Mutation: close and thank on a refused send, or show the failure as a
  // toast instead of the banner above the submit.
  it("stays open and says so when the send fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(reportUser).mockRejectedValueOnce(new Error("no"));
    const onClose = vi.fn();
    render(
      <ReportDialog
        target={{ userId: "b1", username: "bob" }}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: REPORT.send }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      REPORT.failed,
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.done).not.toHaveBeenCalled();
    expect(vi.mocked(reportUser).mock.calls[0][0]).toEqual({ userId: "b1" });

    // The next send clears it: the banner is about the last attempt only.
    fireEvent.click(screen.getByRole("button", { name: REPORT.send }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the blocked people list", () => {
  // Mutation: leave the person in the list after Unblock.
  it("lists who is blocked and drops one on Unblock", async () => {
    render(<BlockedPeopleList />);
    fireEvent.click(
      await screen.findByRole("button", { name: BLOCKED_PEOPLE.unblock }),
    );

    await waitFor(() => expect(unblockUser).toHaveBeenCalledWith("b1"));
    expect(await screen.findByText(BLOCKED_PEOPLE.empty)).toBeTruthy();
  });

  // Mutation: drop the Report button, or send `item` or another id.
  it("reports a blocked person alone, from their row", async () => {
    render(<BlockedPeopleList />);
    fireEvent.click(await screen.findByRole("button", { name: "Report" }));
    fireEvent.click(await screen.findByRole("button", { name: REPORT.send }));

    await waitFor(() =>
      expect(reportUser).toHaveBeenCalledWith({ userId: "b1" }),
    );
  });

  it("says when nobody is blocked", async () => {
    vi.mocked(getBlockedUsers).mockResolvedValueOnce([]);
    render(<BlockedPeopleList />);
    expect(await screen.findByText(BLOCKED_PEOPLE.empty)).toBeTruthy();
  });
});

describe("blocking from a friend's row", () => {
  function show() {
    const onRefetchFriends = vi.fn();
    render(
      <FriendsPanel
        leaderboardOptIn={false}
        accountRegion={NSW_REGION}
        friends={[{ id: "b1", username: "bob", friendshipId: "f1" }] as never}
        friendRequests={[]}
        onRefetchFriends={onRefetchFriends}
        onRefetchShared={() => {}}
        onRefetchNotifications={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actions for bob" }));
    return onRefetchFriends;
  }

  // Mutation: call blockUser without the confirm, or never refetch.
  it("asks first, then blocks and refetches", async () => {
    const refetch = show();
    fireEvent.click(screen.getByRole("menuitem", { name: "Block" }));
    expect(blockUser).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Block" }));

    await waitFor(() => expect(blockUser).toHaveBeenCalledWith("b1"));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  it("opens the report form for that person", async () => {
    show();
    fireEvent.click(screen.getByRole("menuitem", { name: "Report" }));
    expect(await screen.findByLabelText(REPORT.noteLabel)).toBeTruthy();
  });
});
