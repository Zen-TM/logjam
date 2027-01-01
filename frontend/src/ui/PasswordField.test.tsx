import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PasswordField } from "./TextField";

afterEach(cleanup);

describe("PasswordField", () => {
  // Mutations: start `shown` true, and a password is on screen as it is typed;
  // drop `type="button"` from IconButton, and showing it submits the form.
  it("hides the password until asked, and never submits", () => {
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={submitted}>
        <PasswordField
          label="Password"
          value="Aa1!aaaa"
          onChange={() => {}}
          autoComplete="current-password"
        />
      </form>,
    );
    const input = screen.getByLabelText<HTMLInputElement>("Password");
    expect(input.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(input.type).toBe("text");
    expect(input.value).toBe("Aa1!aaaa");
    expect(input.autocomplete).toBe("current-password");

    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(input.type).toBe("password");
    expect(submitted).not.toHaveBeenCalled();
  });
});
