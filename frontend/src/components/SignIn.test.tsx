import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const oidc = vi.hoisted(() => ({
  hasCognitoAccount: vi.fn(() => true),
  signUp: vi.fn(async () => {}),
  confirmSignUp: vi.fn(async () => {}),
  resendSignUpCode: vi.fn(async () => {}),
  forgotPassword: vi.fn(async () => {}),
  confirmForgotPassword: vi.fn(async () => {}),
}));

const usernameAvailable = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../auth/oidc", () => oidc);
vi.mock("../placeUtils", () => ({ usernameAvailable }));
vi.mock("./SignInTerrain", () => ({ default: () => null }));
vi.mock("./useSignInArea", () => ({ default: () => null }));
vi.mock("./Footer", () => ({ default: () => null }));

vi.mock("@logjam/shared", async (original) => {
  const shared = await original<typeof import("@logjam/shared")>();
  return { ...shared, keepsTypedPassword: vi.fn(shared.keepsTypedPassword) };
});

import { keepsTypedPassword, SIGN_IN_COPY } from "@logjam/shared";
import SignIn from "./SignIn";

const onRedirect = vi.fn(async () => {});
const onPasswordSignIn = vi.fn(async () => {});

function draw(error: string | null = null) {
  render(
    <SignIn
      error={error}
      onRedirect={onRedirect}
      onPasswordSignIn={onPasswordSignIn}
    />,
  );
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), {
    target: { value },
  });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const EMAIL = "a@example.com";
const PASSWORD = "Aa1!aaaa";

function fillSignUp() {
  press(SIGN_IN_COPY.goToSignUp);
  type("Name", "A");
  type("Email", EMAIL);
  type("Username", "canyoneer");
  fireEvent.change(screen.getAllByLabelText(/password/i)[0], {
    target: { value: PASSWORD },
  });
  type("Confirm password", PASSWORD);
}

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  oidc.hasCognitoAccount.mockReturnValue(true);
  usernameAvailable.mockResolvedValue(true);
});

describe("SignIn under another issuer", () => {
  // Mutation: draw the forms for every issuer, and a provider that is not
  // Cognito gets fields nothing can submit.
  it("is one button and no field", () => {
    oidc.hasCognitoAccount.mockReturnValue(false);
    draw();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(document.querySelectorAll("input")).toHaveLength(0);
  });

  it("redirects on click and shows a failure above the button", () => {
    oidc.hasCognitoAccount.mockReturnValue(false);
    draw("Couldn't sign in. Try again.");
    expect(screen.getByText("Couldn't sign in. Try again.")).toBeTruthy();
    press("Sign in or create an account");
    expect(onRedirect).toHaveBeenCalledOnce();
  });
});

describe("SignIn under Cognito", () => {
  it("signs in from the page, with no redirect", async () => {
    draw();
    type("Email", EMAIL);
    type("Password", PASSWORD);
    press("Sign in");
    await waitFor(() =>
      expect(onPasswordSignIn).toHaveBeenCalledWith(EMAIL, PASSWORD),
    );
    expect(onRedirect).not.toHaveBeenCalled();
  });

  // Mutation: clear the password in handleSignIn's catch, and a typo in it can't
  // be corrected.
  it("keeps the form and shows what Cognito refused", async () => {
    const refused = new Error("Incorrect email or password.");
    refused.name = "NotAuthorizedException";
    onPasswordSignIn.mockRejectedValueOnce(refused);
    draw();
    type("Email", EMAIL);
    type("Password", PASSWORD);
    press("Sign in");
    await screen.findByText("Incorrect email or password.");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Password/).value).toBe(
      PASSWORD,
    );
  });

  // Mutation: drop the branch, and someone who closed the tab before entering
  // their code is told to confirm with no way to.
  it("asks an unconfirmed account for a fresh code", async () => {
    const unconfirmed = new Error("User is not confirmed.");
    unconfirmed.name = "UserNotConfirmedException";
    onPasswordSignIn.mockRejectedValueOnce(unconfirmed);
    draw();
    type("Email", EMAIL);
    type("Password", PASSWORD);
    press("Sign in");
    await screen.findByLabelText(/^Verification code/);
    expect(oidc.resendSignUpCode).toHaveBeenCalledWith(EMAIL);
  });

  // Mutation: drop the check, and a bare Enter leaves the page for the
  // provider's.
  it("asks for a blank password instead of sending it", async () => {
    draw();
    type("Email", EMAIL);
    press("Sign in");
    await screen.findByText("Enter your password.");
    expect(onPasswordSignIn).not.toHaveBeenCalled();
  });

  // Mutation: drop either tick check in handleSignUp, and an account exists that
  // never agreed to the terms or confirmed its age on this form.
  it("will not sign up without the terms", async () => {
    draw();
    fillSignUp();
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    press(SIGN_IN_COPY.createAccount);
    await screen.findByText(/Agree to the Terms of Use/);
    expect(oidc.signUp).not.toHaveBeenCalled();
  });

  // Mutation: drop the `signUpFormProblem` call in handleSignUp.
  it("will not sign up without a name", async () => {
    draw();
    fillSignUp();
    type("Name", "");
    fireEvent.click(screen.getByRole("checkbox", { name: /Terms of Use/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    press(SIGN_IN_COPY.createAccount);
    await screen.findByText("Enter your name.");
    expect(oidc.signUp).not.toHaveBeenCalled();
  });

  it("will not sign up without the age", async () => {
    draw();
    fillSignUp();
    fireEvent.click(screen.getByRole("checkbox", { name: /agree to the/ }));
    press(SIGN_IN_COPY.createAccount);
    await screen.findByText(/Confirm you are 18 or older/);
    expect(oidc.signUp).not.toHaveBeenCalled();
  });

  // Mutation: pass the username field instead of signedUpUsername, and consent
  // is recorded for ticks nobody made, on an account the form never signed up.
  it("records no consent for an account it did not sign up", async () => {
    const unconfirmed = new Error("User is not confirmed.");
    unconfirmed.name = "UserNotConfirmedException";
    onPasswordSignIn.mockRejectedValueOnce(unconfirmed);
    draw();
    press(SIGN_IN_COPY.goToSignUp);
    type("Username", "typed_not_sent");
    fireEvent.click(screen.getAllByRole("button", { name: "Sign in" })[0]);
    type("Email", EMAIL);
    type("Password", PASSWORD);
    press("Sign in");
    await screen.findByLabelText(/^Verification code/);
    type("Verification code", "123456");
    press("Verify");
    await waitFor(() =>
      expect(onPasswordSignIn).toHaveBeenLastCalledWith(
        EMAIL,
        PASSWORD,
        undefined,
      ),
    );
  });

  // Mutation: drop the check in handleSignUp, and someone learns the name is
  // taken only after the email code.
  it("stops a taken username before anything is sent to Cognito", async () => {
    usernameAvailable.mockResolvedValue(false);
    draw();
    fillSignUp();
    fireEvent.click(screen.getByRole("checkbox", { name: /agree to the/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    press(SIGN_IN_COPY.createAccount);
    await screen.findByText("That username is taken. Choose another.");
    expect(oidc.signUp).not.toHaveBeenCalled();
    expect(usernameAvailable).toHaveBeenCalledWith("canyoneer");
  });

  it("says a username is taken on leaving the field", async () => {
    usernameAvailable.mockResolvedValue(false);
    draw();
    press(SIGN_IN_COPY.goToSignUp);
    type("Username", "canyoneer");
    fireEvent.blur(screen.getByLabelText(/^Username/));
    await screen.findByText("That username is taken. Choose another.");
  });

  // Mutation: drop the `usernameNow` comparison, and a late answer about the old
  // name lands under the new one.
  it("drops an answer about a name the field has moved on from", async () => {
    let answer: (free: boolean) => void = () => {};
    usernameAvailable.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    draw();
    press(SIGN_IN_COPY.goToSignUp);
    type("Username", "canyoneer");
    fireEvent.blur(screen.getByLabelText(/^Username/));
    type("Username", "canyoneer2");
    await act(async () => answer(false));
    expect(
      screen.queryByText("That username is taken. Choose another."),
    ).toBeNull();
  });

  it("signs a verified account in with the username it chose", async () => {
    draw();
    fillSignUp();
    fireEvent.click(screen.getByRole("checkbox", { name: /agree to the/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /18 or older/ }));
    press(SIGN_IN_COPY.createAccount);
    await screen.findByLabelText("Verification code", { exact: false });
    expect(oidc.signUp).toHaveBeenCalledWith(EMAIL, PASSWORD, "A");
    type("Verification code", "123456");
    press("Verify");
    await waitFor(() =>
      expect(onPasswordSignIn).toHaveBeenCalledWith(
        EMAIL,
        PASSWORD,
        "canyoneer",
      ),
    );
    expect(oidc.confirmSignUp).toHaveBeenCalledWith(EMAIL, "123456");
  });

  it("resets a forgotten password on the page", async () => {
    draw();
    press("Forgot password?");
    type("Email", EMAIL);
    press("Send reset code");
    await screen.findByLabelText("Reset code", { exact: false });
    expect(oidc.forgotPassword).toHaveBeenCalledWith(EMAIL);
    type("Reset code", "123456");
    type("New password", PASSWORD);
    type("Confirm new password", PASSWORD);
    press("Reset password");
    await screen.findByText("Password reset. Sign in to continue.");
    expect(oidc.confirmForgotPassword).toHaveBeenCalledWith(
      EMAIL,
      "123456",
      PASSWORD,
    );
  });
});

describe("the terms tick", () => {
  // Mutations: put the links back in a <label>, or drop the `closest("a")` check,
  // and opening the terms answers the question about them.
  it("links its words, and opening one leaves the box alone", () => {
    draw();
    press(SIGN_IN_COPY.goToSignUp);
    const tick = screen.getByRole("checkbox", {
      name: "I agree to the Terms of Use and acknowledge the Privacy Policy.",
    }) as HTMLInputElement;
    const terms = screen.getByRole("link", { name: "Terms of Use" });
    expect(terms.getAttribute("href")).toBe("/tos.html");
    expect(terms.closest("label")).toBeNull();
    fireEvent.click(terms);
    fireEvent.click(screen.getByRole("link", { name: "Privacy Policy" }));
    expect(tick.checked).toBe(false);
    fireEvent.click(screen.getByText(/I agree to the/));
    expect(tick.checked).toBe(true);
  });
});

// Mutation: delete the `setPassword("")` in `goTo`.
describe("SignIn, going from Sign in to Sign up", () => {
  afterEach(cleanup);
  it("does not carry the password typed on Sign in", () => {
    draw();
    type("Email", EMAIL);
    type("Password", "wrong-password");
    press(SIGN_IN_COPY.goToSignUp);
    for (const field of screen.getAllByLabelText(/password/i)) {
      expect((field as HTMLInputElement).value).toBe("");
    }
  });
});

describe("SignIn, on every change of screen", () => {
  // The rule itself is tested in `shared/src/signInForm.test.ts`. Mutation: write
  // the comparison in `goTo` again, and the two clients can drift.
  it("asks the shared rule whether to keep the password", () => {
    draw();
    press("Forgot password?");
    expect(keepsTypedPassword).toHaveBeenLastCalledWith(
      "signIn",
      "forgotPassword",
    );
    press("Back to sign in");
    expect(keepsTypedPassword).toHaveBeenLastCalledWith(
      "forgotPassword",
      "signIn",
    );
  });
});

describe("SignIn, after a password reset", () => {
  async function resetAfterWrongPassword() {
    onPasswordSignIn.mockRejectedValueOnce(new Error("refused"));
    draw();
    type("Email", EMAIL);
    type("Password", "wrong-password");
    press("Sign in");
    await screen.findByText("Couldn't sign in. Try again.");
    press("Forgot password?");
    press("Send reset code");
    await screen.findByLabelText(/^Reset code/);
    type("Reset code", "123456");
    type("New password", PASSWORD);
    type("Confirm new password", PASSWORD);
  }

  // Mutation: delete the `setPassword("")` in `goTo`.
  it("does not bring back the password refused before it", async () => {
    await resetAfterWrongPassword();
    press("Reset password");
    await screen.findByText("Password reset. Sign in to continue.");
    expect(screen.getByLabelText<HTMLInputElement>(/^Password/).value).toBe("");
    expect(screen.getByLabelText<HTMLInputElement>(/^Email/).value).toBe(EMAIL);
  });

  // Mutation: delete the `key`s on the forms, and "New password" becomes the
  // Email box, which a password manager may still take for a password's.
  it("gives each screen its own inputs", async () => {
    await resetAfterWrongPassword();
    const before = [...document.querySelectorAll("input")];
    press("Reset password");
    await screen.findByText("Password reset. Sign in to continue.");
    const after = [...document.querySelectorAll("input")];
    expect(before.length).toBeGreaterThanOrEqual(3);
    expect(after.length).toBeGreaterThanOrEqual(2);
    for (const input of after) expect(before).not.toContain(input);
  });

  // Mutation: delete the hidden username input from the reset form.
  it("tells a password manager whose password is being reset", async () => {
    await resetAfterWrongPassword();
    const username = document.querySelector<HTMLInputElement>(
      'input[autocomplete="username"]',
    );
    expect(username?.value).toBe(EMAIL);
  });
});
