import { importFailureMessage, t } from "@logjam/shared";

/**
 * What the log may say about a failed import: its code, else the error's class.
 * Never the error or its message, which can carry the file's name and URI.
 * Guard: failureLabel.test.ts, which also reads the callers.
 */
export function failureLabel(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.name : "unknown";
}

/**
 * What the user reads when a file another app handed over can't be imported.
 * `tooLarge` is the screen's own refusal, before the kind of file is known; each
 * import then has a lower cap and words of its own.
 */
export function incomingFailureText(err: unknown, tooLarge: string): string {
  return err instanceof Error && err.message === tooLarge
    ? tooLarge
    : importFailureMessage(err, t`Couldn't import that file.`);
}
