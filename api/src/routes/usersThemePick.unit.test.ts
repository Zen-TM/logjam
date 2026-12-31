// A theme is per device: the account neither serves nor stores one. A Logjam GPS
// build from before that still PATCHes `themeSchemeId` alone and must get a 200
// (ADR 0022).
//
// Mutation: carry `themeSchemeId` through `normalizeUserUiPreferences` and the
// GET and stored-pick cases go red; drop `themeSchemeId !== undefined` from the
// PATCH's condition in users.ts and the old build's case is a 400.
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ uiPreferences: {} as unknown }));
const update = vi.hoisted(() => vi.fn());

const row = () => ({
  id: "user-1",
  subject: "sub-1",
  email: "a@example.com",
  storageUsedBytes: 0n,
  storageQuotaBytes: 0n,
  uiPreferences: stored.uiPreferences,
  monthlyComputeCredits: 0,
});

vi.mock("../lib/env", () => ({ getEnv: () => process.env }));
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { sub: "sub-1", email: "a@example.com", username: "a" };
    next();
  },
}));
vi.mock("../middleware/rateLimit", () => ({
  userPatchLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
  usernameCheckLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock("../lib/computeCredits", () => ({
  getMonthlyCreditUsage: async () => ({ quota: 0, used: 0, resetAt: null }),
}));
vi.mock("../lib/egressQuota", () => ({
  getEgressUsage: async () => ({ quota: 0n, used: 0n, resetAt: null }),
}));
vi.mock("../lib/customFieldDefs", () => ({
  defsForUserResponse: async () => ({}),
}));
vi.mock("../services/prisma", () => {
  const user = {
    findUnique: async () => row(),
    findUniqueOrThrow: async () => row(),
    update,
  };
  return {
    default: {
      user,
      $transaction: (run: (tx: unknown) => unknown) =>
        run({ user, $executeRaw: async () => 1 }),
    },
  };
});

import { errorHandler } from "../middleware/errorHandler";
import usersRouter from "./users";

const app = express();
app.use(express.json());
app.use("/users", usersRouter);
app.use(errorHandler);

beforeEach(() => {
  stored.uiPreferences = {};
  update.mockReset().mockImplementation(async ({ data }) => ({
    ...row(),
    ...data,
  }));
});

describe("the theme on /users/me", () => {
  it("is not served, even when an account stored one", async () => {
    stored.uiPreferences = { themeSchemeId: "basalt" };
    const res = await request(app).get("/users/me");
    expect(res.status).toBe(200);
    expect(res.body.uiPreferences).not.toHaveProperty("themeSchemeId");
    expect(res.body.uiPreferences.notifications).toBeTruthy();
  });

  it("is accepted from an old build and not stored", async () => {
    const res = await request(app)
      .patch("/users/me")
      .send({ themeSchemeId: "ghostGum" });
    expect(res.status).toBe(200);
    expect(update.mock.calls[0][0].data.uiPreferences).not.toHaveProperty(
      "themeSchemeId",
    );
  });

  it("leaves the account when another preference is saved", async () => {
    stored.uiPreferences = { themeSchemeId: "basalt" };
    await request(app).patch("/users/me").send({ leaderboardOptIn: true });
    expect(update.mock.calls[0][0].data.uiPreferences).not.toHaveProperty(
      "themeSchemeId",
    );
  });
});
