// The forms' source, read as text: Android autofill and the screen's privacy
// rules hang on props and lines no renderer-free test can reach otherwise.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SIGN_IN_COPY } from "@logjam/shared";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "AccountForms.tsx"), "utf8");
const fields = [
  ...source.matchAll(/<(?:Text|Password)Field\b[\s\S]*?\/>/g),
].map(([m]) => m);
const label = (field: string) => {
  const m = /label=(?:"([^"]+)"|\{t`([^`]+)`\})/.exec(field);
  return m?.[1] ?? m?.[2] ?? "";
};

describe("AccountForms", () => {
  it("reads its fields at all", () => {
    expect(fields.length).toBeGreaterThanOrEqual(7);
  });

  // Mutation: draw a password as a TextField, or start `shown` true in PasswordField.
  it("hides every password as it is typed", () => {
    const passwords = fields.filter(
      (f) =>
        /password/i.test(label(f)) || /autoComplete="[a-z-]*password"/.test(f),
    );
    expect(passwords.length).toBeGreaterThanOrEqual(3);
    for (const f of passwords) expect(f).toMatch(/^<PasswordField/);
    const kit = readFileSync(join(__dirname, "../ui/TextField.tsx"), "utf8");
    const field = kit.slice(kit.indexOf("export function PasswordField"));
    expect(field).toContain("const [shown, setShown] = useState(false);");
    expect(field).toMatch(/\{\.\.\.props\}\s+secureTextEntry=\{!shown\}/);
  });

  // Mutation: set the sign-in field's autoComplete to "new-password".
  it("tells autofill which password is being asked for", () => {
    const signIn = fields.find((f) => label(f) === "Password")!;
    const fresh = fields.filter((f) => f.includes('"new-password"'));
    expect(fresh).toHaveLength(2);
    expect(signIn).toContain('autoComplete="current-password"');
    expect(signIn).toContain('textContentType="password"');
    for (const f of fields.filter((f) =>
      /^(New password|Confirm password)$/.test(label(f)),
    ))
      expect(f).toContain('autoComplete="new-password"');
  });

  // The rule itself is tested in `shared/src/signInForm.test.ts`. Mutations: write
  // the comparison here again; or clear the password for any answer but "done",
  // and a refused sign-in has to be typed again and an email code signs in blank.
  it("clears the password by the shared rule, and once the sign-in is done", () => {
    const goTo = /const goTo =[\s\S]*?\n {2}};/.exec(source)![0];
    expect(goTo).toContain(
      "if (!keepsTypedPassword(screen, next)) clearPasswords();",
    );
    const signInWith = /const signInWith =[\s\S]*?\n {2}};/.exec(source)![0];
    expect(signInWith).toMatch(
      /if \(result\.type === "done"\) \{\s+clearPasswords\(\);\s+\}/,
    );
    // Those two, and nowhere else: a third call is a rule of this client's own.
    expect(source.match(/clearPasswords\(\)/g)).toHaveLength(2);
    expect(source.match(/set(Confirm)?Password\(/g)).toHaveLength(2);
  });

  // Mutation: console.error the password, or write it to a store.
  it("never logs or stores a password", () => {
    expect(source).not.toMatch(/console\.[a-z]+\([^)]*assword/);
    expect(source).not.toMatch(/AsyncStorage|SecureStore|setItem|Keychain/);
  });
});

// Mutation: type "Create account" (or any value of `SIGN_IN_COPY`) back into
// AccountForms.tsx or ConsentGate.tsx: the two clients then word it alone.
describe("the sign-in words", () => {
  const consent = readFileSync(join(__dirname, "ConsentGate.tsx"), "utf8");
  it.each(
    Object.values(SIGN_IN_COPY).filter(
      (words) => words !== SIGN_IN_COPY.signIn,
    ),
  )("draws %s from the shared copy", (words) => {
    expect(source).not.toContain(`"${words}"`);
    expect(consent).not.toContain(`"${words}"`);
  });
});
