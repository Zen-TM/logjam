import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TripPlanSummary } from "@logjam/shared";
import MorePanel from "./MorePanel";

afterEach(cleanup);

const invited = { status: "invited" } as TripPlanSummary;

const rows = () =>
  screen
    .getAllByRole("listitem")
    .map((row) => row.querySelector("button")?.textContent);

// Logjam GPS's More hub, in its order and words. Mutations: list `NAV`'s items
// in another order, or put Plans' count on Inbox's row.
describe("the More page", () => {
  it("lists Inbox, Plans, Friends, Settings and Account", () => {
    render(<MorePanel badgeCounts={{}} plans={null} onOpen={() => {}} />);
    expect(rows()).toEqual([
      "Inbox",
      "Plans",
      "Friends",
      "Settings",
      "Account",
    ]);
    expect(screen.getByRole("heading", { name: "More" })).toBeTruthy();
  });

  it("badges Inbox and Plans, and words each badge for a screen reader", () => {
    render(
      <MorePanel
        badgeCounts={{ inbox: 3, plans: 1 }}
        plans={[invited]}
        onOpen={() => {}}
      />,
    );
    const [inbox, plansRow] = screen.getAllByRole("listitem");
    expect(inbox.textContent).toContain("3");
    expect(plansRow.textContent).toContain("1");
    expect(screen.getByText("3 unread")).toBeTruthy();
    expect(screen.getByText("1 invited")).toBeTruthy();
    // What waits is the badge; the subtitle only says what is coming.
    expect(screen.queryByText("1 waiting on you")).toBeNull();
  });

  it("says nothing is planned on Plans' row once the list has loaded", () => {
    render(<MorePanel badgeCounts={{}} plans={[]} onOpen={() => {}} />);
    expect(screen.getByText("Nothing planned")).toBeTruthy();
  });

  it("opens the row's page", () => {
    const open = vi.fn();
    render(<MorePanel badgeCounts={{}} plans={null} onOpen={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Friends" }));
    expect(open).toHaveBeenCalledWith("friends");
  });
});
