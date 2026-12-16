import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ACCOUNT_FOOTER_LINKS } from "@logjam/shared";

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
});
