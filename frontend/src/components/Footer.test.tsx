import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_FOOTER_LINKS, BUG_REPORT_MAILTO } from "@logjam/shared";

import Footer from "./Footer";

afterEach(cleanup);

describe("Footer", () => {
  // Mutation: list a link in Footer by hand instead of from ACCOUNT_FOOTER_LINKS, or drop one.
  it("shows every account footer link, then Source", () => {
    render(<Footer />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual([
      ...ACCOUNT_FOOTER_LINKS.map((link) => link.label),
      "Source",
    ]);
  });

  // Mutation: drop the button branch, and a signed-in user is sent to email;
  // or drop the mailto, and someone who can't sign in has no way to say so.
  it("opens the bug form when signed in, and an email when not", () => {
    const { rerender } = render(<Footer />);
    expect(
      screen.getByRole("link", { name: "Report a bug" }).getAttribute("href"),
    ).toBe(BUG_REPORT_MAILTO);
    const onReportBug = vi.fn();
    rerender(<Footer onReportBug={onReportBug} />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    expect(onReportBug).toHaveBeenCalledOnce();
  });
});
