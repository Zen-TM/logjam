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
