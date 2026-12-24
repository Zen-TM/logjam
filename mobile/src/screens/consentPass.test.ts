import { describe, expect, it } from "vitest";

import { markNoResponse } from "../api/noResponse";
import { mayPassUnrecorded } from "./consentPass";

describe("mayPassUnrecorded", () => {
  // Mutation: drop `!newAccount &&`, or return `!newAccount` alone.
  it("passes only an account that agreed before, and only with no answer", () => {
    const unanswered = markNoResponse(new TypeError("Network request failed"));
    expect(mayPassUnrecorded(unanswered, false)).toBe(true);
    expect(mayPassUnrecorded(unanswered, true)).toBe(false);
    expect(mayPassUnrecorded(new Error("refused"), false)).toBe(false);
  });
});
