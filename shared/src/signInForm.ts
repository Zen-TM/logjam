// What Logjam Web's and Logjam GPS's own sign-in and sign-up forms decide
// before and after they reach Cognito (ADR 0045), so the two cannot drift
// (ADR 0020). Each client draws the forms itself.
import { t } from "./i18n.js";
import { REGIONS, soleRegion, type Region } from "./regions.js";
import { usernameRule, isValidUsername } from "./username.js";

/**
 * The words both clients' sign-up, verify and reset forms draw. The age line
 * is a legal attestation, so the two cannot word it differently. Guards:
 * `AccountForms.test.ts` and the Logjam Web form tests read these, not a copy.
 */
export const SIGN_IN_COPY = {
  createAccount: t`Create account`,
  creatingAccount: t`Creating account…`,
  /** The link from the sign-in form to the sign-up form. */
  goToSignUp: t`Create an account`,
  /** Before the link back to sign-in: "Have an account? Sign in". */
  haveAccount: t`Have an account?`,
  signIn: t`Sign in`,
  resendCode: t`Send a new code`,
  showPassword: t`Show password`,
  hidePassword: t`Hide password`,
  ageConfirm: t`I am 18 or older`,
  resetIntro: t`Enter your email and we'll send you a reset code.`,
} as const;

/** The screens both clients' sign-in forms move between. */
export type SignInScreen =
  | "signIn"
  | "signUp"
  | "confirmSignUp"
  | "forgotPassword"
  | "confirmForgotPassword";

/**
 * Whether the typed passwords survive going from one screen to another. The
 * sign-up's email code signs in with the password typed before it, and a
 * refused sign-in stays put, so a typo can be corrected. Any other move drops
 * them, so a refused password is not waiting after a reset.
 */
export function keepsTypedPassword(
  from: SignInScreen,
  to: SignInScreen,
): boolean {
  return from === to || to === "confirmSignUp";
}

/**
 * Logjam Web's sign-in card description, which names the region while there
 * is one. It lives here so the page and its link preview (index.html's tags)
 * share one declaration. Guards: `signInForm.test.ts` ("names the region
 * while there is one, and no region with several") and
 * `frontend/src/linkPreview.test.ts`.
 */
export function signInIntro(regions: readonly Region[] = REGIONS): string {
  const only = soleRegion(regions);
  return only
    ? t`Your private map and logbook for off-track trips in ${only.fullName}.`
    : t`Your private map and logbook for off-track trips.`;
}

/** The verify form's intro: where the code went, and where it may be hiding. */
export function verifyIntro(email: string): string {
  return t`We sent a code to ${email.trim()}. Check your spam folder too.`;
}

/** "Send a new code (30s)": the resend button while it cannot be pressed. */
export function resendCodeWaiting(seconds: number): string {
  return t`Send a new code (${seconds}s)`;
}

export const PASSWORD_HINT = t`At least 8 characters, with an upper and a lower case letter, a number and a symbol.`;

const PASSWORD_PATTERN =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/;

export const isValidPassword = (password: string): boolean =>
  PASSWORD_PATTERN.test(password);

// Pragmatic and deliberately not RFC 5322: it catches a missing @ or domain, a
// space or a trailing dot before a round trip. Cognito decides acceptance.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isValidEmailFormat = (email: string): boolean =>
  EMAIL_PATTERN.test(email.trim());

export type SignUpFormProblem = {
  field: "email" | "username" | "form";
  message: string;
};

/** The first thing wrong with the sign-up form, or null when it can be sent. */
export function signUpFormProblem(form: {
  name: string;
  email: string;
  username: string;
  password: string;
  confirmPassword: string;
  agreed: boolean;
  ageConfirmed: boolean;
}): SignUpFormProblem | null {
  // The pool requires it (infra/terraform/envs/prod/cognito.tf).
  if (!form.name.trim()) {
    return { field: "form", message: t`Enter your name.` };
  }
  if (!isValidEmailFormat(form.email)) {
    return { field: "email", message: t`Enter a valid email address.` };
  }
  if (!isValidUsername(form.username)) {
    return { field: "username", message: usernameRule() };
  }
  if (form.password !== form.confirmPassword) {
    return { field: "form", message: t`Passwords do not match` };
  }
  if (!isValidPassword(form.password)) {
    return {
      field: "form",
      message: t`Password must be at least 8 characters and include uppercase, lowercase, number, and symbol`,
    };
  }
  if (!form.agreed) {
    return {
      field: "form",
      message: t`Agree to the Terms of Use and Privacy Policy to sign up.`,
    };
  }
  if (!form.ageConfirmed) {
    return {
      field: "form",
      message: t`Confirm you are 18 or older to sign up.`,
    };
  }
  return null;
}

// Cognito's answers about this person or this attempt, which the form shows.
// Anything else means the form cannot finish here (a flow the app client no
// longer allows, a forced password reset, a blocked request), so the provider's
// own page takes over.
const FORM_ANSWERS = new Set([
  "NotAuthorizedException",
  "UserNotConfirmedException",
  "UserNotFoundException",
  "LimitExceededException",
  "TooManyRequestsException",
]);

/**
 * Whether a failed password sign-in stays on the form. Cognito's own answer
 * does; so does any failure while offline, because the provider's page could
 * not load either. Anything else hands over to the provider's page.
 */
export function failureStaysOnForm(err: unknown, online: boolean): boolean {
  return !online || (err instanceof Error && FORM_ANSWERS.has(err.name));
}

/**
 * Before sign-up, so no token. Unknown counts as free: the welcome form
 * catches a clash. `headers` carries a client's version header.
 */
export async function usernameAvailable(
  apiBaseUrl: string,
  username: string,
  headers: Record<string, string> = {},
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    const res = await fetch(
      `${apiBaseUrl}/users/username-available?username=${encodeURIComponent(username)}`,
      { headers, signal: controller.signal },
    );
    return !res.ok || (await res.json()).available !== false;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}
