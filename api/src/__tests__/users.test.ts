import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { CURRENT_CONSENT_VERSION } from "../constants/consent";
import { MAX_SLOPE_BANDS } from "@logjam/shared";
import prisma from "../services/prisma";
import { ALICE_ID } from "./_actors";
import { waitForLockWaiter } from "./_waitForLock";
import { throttleWrites } from "./_rateLimitGate";

// A PATCH here may have to wait out `userPatchLimiter`'s 60 s window (30
// requests per user): this file sends 30 on its own, and the file before it
// may have spent some. Longer timeouts for hooks too (see placeTypes.test.ts).
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

// Requires `make dev` running with AUTH_MODE=fake (requests = seeded alice).
//
// NOTE: DELETE /users/me is intentionally NOT exercised here. It permanently
// wipes the authenticated user (alice) and every owned record, which would
// destroy the shared seed for all other integration tests running against the
// same local DB. The cascade-delete + S3 cleanup path it drives is covered by
// unit tests (s3Cleanup throws on failure); a dedicated destructive test would
// need an isolated throwaway user, which fake auth (always alice) cannot
// impersonate.
const API_URL = process.env.API_URL ?? "http://localhost:8080";
const AUTH = { Authorization: "Bearer fake-token" } as const;

/**
 * Every PATCH that is not the staged race goes through this: it reads the
 * per-user budget off the response, waits for the window when it is spent, and
 * retries a 429 (see `throttleWrites`).
 */
async function patchMe(body: object) {
  const send = () => request(API_URL).patch("/users/me").set(AUTH).send(body);
  const first = await send();
  return (await throttleWrites(first)) ? await send() : first;
}

describe("users routes (fake auth = alice)", () => {
  it("GET /users/me returns the profile with normalized numeric storage fields", async () => {
    const res = await request(API_URL).get("/users/me").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.username).toBe("alice");
    // serializeUserForResponse converts BigInt storage to Number.
    expect(typeof res.body.storageUsedBytes).toBe("number");
    expect(typeof res.body.storageQuotaBytes).toBe("number");
    // uiPreferences is normalized into the canonical shape.
    expect(res.body.uiPreferences).toBeTruthy();
    expect(res.body.uiPreferences.notifications).toBeTruthy();
    // Derived monthly-tile-usage fields are augmented onto the response.
    expect(typeof res.body.monthlyComputeUsage).toBe("number");
    expect(typeof res.body.monthlyComputeCredits).toBe("number");
    expect(typeof res.body.monthlyComputeResetAt).toBe("string");
  });

  // PATCH /users/me must include the derived monthlyComputeUsage and
  // monthlyComputeResetAt (not DB columns), because the frontend replaces its
  // cached user with this response.
  it("PATCH /users/me returns the derived monthly-tile-usage fields", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const res = await patchMe({
      slopeBands: before.body.uiPreferences.slopeBands,
    });
    expect(res.status).toBe(200);
    expect(typeof res.body.monthlyComputeUsage).toBe("number");
    expect(typeof res.body.monthlyComputeCredits).toBe("number");
    expect(typeof res.body.monthlyComputeResetAt).toBe("string");
  });

  it("PATCH /users/me rejects an empty update body", async () => {
    const res = await patchMe({});
    expect(res.status).toBe(400);
  });

  it("PATCH /users/me rejects an invalid username", async () => {
    const res = await patchMe({ username: "no spaces allowed!" });
    expect(res.status).toBe(400);
  });

  // When a chosen username is already taken, the refusal must inform the user
  // rather than returning a generic conflict error.
  // Mutation: answer a P2002 by `meta.target` again.
  it("PATCH /users/me says a taken username is taken", async () => {
    const res = await patchMe({ username: "bob" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("That username is taken. Choose another.");
  });

  // Two usernames that differ only in case are one username:
  // `users_username_as_read_key` holds the lower-case form. Mutation: drop the
  // index and this rename succeeds, taking alice's username off the seed.
  it("PATCH /users/me refuses a username that differs only in case", async () => {
    try {
      const res = await patchMe({ username: "Bob" });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("That username is taken. Choose another.");
    } finally {
      // Under the mutation above the rename lands; the export test later in
      // this file expects "alice" back.
      await patchMe({ username: "alice" });
    }
  });

  it("PATCH /users/me rejects an invalid themeSchemeId", async () => {
    const res = await patchMe({ themeSchemeId: "not-a-real-scheme" });
    expect(res.status).toBe(400);
  });

  it("PATCH /users/me stores a retired scheme id as the scheme it became, and restores", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const original = before.body.uiPreferences.themeSchemeId;
    try {
      const res = await patchMe({ themeSchemeId: "ironbark" });
      expect(res.status).toBe(200);
      expect(res.body.uiPreferences.themeSchemeId).toBe("scribblyGum");
    } finally {
      // There is no way to unset a pick, so an account that had none keeps
      // the retired id's scheme.
      if (original) {
        await patchMe({ themeSchemeId: original });
      }
    }
  });

  // An old client (ADR 0022) still sends the retired GeoPDF preferences. They
  // must not fail the whole request. Mutation: make the body validation strict,
  // or have isNotificationPreferences reject unknown keys, and this is a 400.
  it("PATCH /users/me ignores the retired GeoPDF preferences an old client sends", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const original = before.body.uiPreferences.notifications.topoEmail;
    try {
      const res = await patchMe({
        autoDownloadGeoPdfs: true,
        notifications: { geoPdfEmail: true, topoEmail: !original },
      });
      expect(res.status).toBe(200);
      expect(res.body.uiPreferences.notifications.topoEmail).toBe(!original);
    } finally {
      await patchMe({ notifications: { topoEmail: original } });
    }
  });

  it("PATCH /users/me updates the email notification preferences and restores them", async () => {
    const keys = ["topoEmail", "exportEmail"] as const;
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const original: Record<string, boolean> = Object.fromEntries(
      keys.map((k) => [k, before.body.uiPreferences.notifications[k]]),
    );

    const flipped = Object.fromEntries(keys.map((k) => [k, !original[k]]));
    const toggled = await patchMe({ notifications: flipped });
    expect(toggled.status).toBe(200);
    for (const k of keys) {
      expect(toggled.body.uiPreferences.notifications[k]).toBe(!original[k]);
    }

    // Restore so the seed user is left as found.
    const restore = await patchMe({ notifications: original });
    expect(restore.status).toBe(200);
    for (const k of keys) {
      expect(restore.body.uiPreferences.notifications[k]).toBe(original[k]);
    }
  });

  it("PATCH /users/me stores the user's slope bands, and restores", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const original = before.body.uiPreferences.slopeBands;
    expect(original.length).toBeGreaterThan(0);
    const bands = [
      { fromDeg: 30, toDeg: 45, colour: "#ffff00ff" },
      { fromDeg: 45, toDeg: 90, colour: "#ff0000ff" },
    ];
    try {
      const res = await patchMe({ slopeBands: bands });
      expect(res.status).toBe(200);
      expect(res.body.uiPreferences.slopeBands).toEqual(bands);
    } finally {
      await patchMe({ slopeBands: original });
    }
  });

  // Two PATCHes with different keys, both past their reads when the row frees
  // (the test holds it until both wait), must both land. Mutation: read the
  // stored preferences before the row lock in PATCH /users/me (as resolveUser
  // does) and the second write puts back the first one's key: red.
  it("PATCH /users/me keeps both keys of two overlapping PATCHes", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    const original = before.body.uiPreferences;
    const copyPlaceMedia = !original.copyPlaceMedia;
    const leaderboardOptIn = !original.leaderboardOptIn;
    try {
      // The two PATCHes below must not be rate-limited: a 429 answers before
      // Postgres, and the wait for two blocked backends would time out. This
      // write leaves more than three tokens (`throttleWrites` waits otherwise).
      await patchMe({ copyPlaceMedia: original.copyPlaceMedia });
      const patch = (body: object) =>
        request(API_URL)
          .patch("/users/me")
          .set(AUTH)
          .send(body)
          .then((res) => res);
      let pending!: Promise<{ status: number }[]>;
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT id FROM users WHERE id = ${ALICE_ID} FOR UPDATE`;
          pending = Promise.all([
            patch({ copyPlaceMedia }),
            patch({ leaderboardOptIn }),
          ]);
          await waitForLockWaiter(2);
        },
        { timeout: 10_000 },
      );
      expect((await pending).map((res) => res.status)).toEqual([200, 200]);
      const after = await request(API_URL).get("/users/me").set(AUTH);
      expect(after.body.uiPreferences.copyPlaceMedia).toBe(copyPlaceMedia);
      expect(after.body.uiPreferences.leaderboardOptIn).toBe(leaderboardOptIn);
    } finally {
      await patchMe({
        copyPlaceMedia: original.copyPlaceMedia,
        leaderboardOptIn: original.leaderboardOptIn,
      });
    }
  });

  // Mutation: store `regions` as sent, and an id no region has reaches both
  // clients; or accept [] or only unknown ids, and an account that chose
  // something is silently given NSW.
  it("PATCH /users/me stores the chosen regions, dropping unknown ids", async () => {
    const before = await request(API_URL).get("/users/me").set(AUTH);
    expect(before.body.uiPreferences.regions).toEqual(["nsw"]);
    const res = await patchMe({ regions: ["atlantis", "nsw"] });
    expect(res.status).toBe(200);
    expect(res.body.uiPreferences.regions).toEqual(["nsw"]);
    for (const regions of [[], "nsw", [7], null, ["atlantis"]]) {
      const bad = await patchMe({ regions });
      expect(bad.status).toBe(400);
    }
    const tooMany = await patchMe({
      regions: Array.from({ length: 65 }, () => "nsw"),
    });
    expect(tooMany.status).toBe(413);
  });

  // Mutation: store `units` as sent, and a value no formatter knows reaches
  // both clients; or drop the PATCH branch, and a choice is never kept.
  it("PATCH /users/me stores a units choice and refuses any other value", async () => {
    try {
      const res = await request(API_URL)
        .patch("/users/me")
        .set(AUTH)
        .send({ units: "imperial" });
      expect(res.status).toBe(200);
      expect(res.body.uiPreferences.units).toBe("imperial");
      const read = await request(API_URL).get("/users/me").set(AUTH);
      expect(read.body.uiPreferences.units).toBe("imperial");
      for (const units of ["furlongs", "", null, 7, ["metric"]]) {
        const bad = await request(API_URL)
          .patch("/users/me")
          .set(AUTH)
          .send({ units });
        expect(bad.status).toBe(400);
      }
    } finally {
      // A stored choice cannot be unset; "metric" is what the seeded user's
      // home region (NSW) reads anyway.
      await request(API_URL)
        .patch("/users/me")
        .set(AUTH)
        .send({ units: "metric" });
    }
  });

  // Mutation: store the body's bands without `parseSlopeBands`, and a band
  // MapLibre cannot draw reaches both clients' maps.
  it("PATCH /users/me rejects slope bands the editor would not accept", async () => {
    for (const slopeBands of [
      [],
      [{ fromDeg: 40, toDeg: 30, colour: "#ff0000ff" }],
      [{ fromDeg: 40, toDeg: 50, colour: "red" }],
    ]) {
      const res = await patchMe({ slopeBands });
      expect(res.status).toBe(400);
    }
  });

  // Mutation: drop the length check before `parseSlopeBands`, and an
  // over-long list is a 400 checked element by element.
  it("PATCH /users/me answers too many slope bands with 413", async () => {
    const slopeBands = Array.from({ length: MAX_SLOPE_BANDS + 1 }, (_, i) => ({
      fromDeg: i * 10,
      toDeg: i * 10 + 10,
      colour: "#ff0000ff",
    }));
    const res = await patchMe({ slopeBands });
    expect(res.status).toBe(413);
  });

  // Consent boundary: the server is the integrity half of the
  // re-consent mechanism — it must reject any consentVersion other than the
  // current constant, and must expose consentVersion so the client gate
  // (frontend needsReconsent/ConsentGate) can fire after a version bump.
  it("PATCH /users/me rejects a consentVersion that is not the current constant", async () => {
    const res = await patchMe({ consentVersion: "2020-01-01" });
    expect(res.status).toBe(400);
  });

  it("PATCH /users/me records the current consent version and sets consentedAt", async () => {
    const res = await patchMe({ consentVersion: CURRENT_CONSENT_VERSION });
    expect(res.status).toBe(200);
    expect(res.body.consentVersion).toBe(CURRENT_CONSENT_VERSION);
    expect(res.body.consentedAt).toBeTruthy();
  });

  it("GET /users/me echoes consentVersion so the client re-consent gate can fire", async () => {
    const res = await request(API_URL).get("/users/me").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("consentVersion");
  });

  it("GET /users/me names the current consent version so a build need not bake it", async () => {
    const res = await request(API_URL).get("/users/me").set(AUTH);
    expect(res.body.currentConsentVersion).toBe(CURRENT_CONSENT_VERSION);
  });

  it("GET /users/me/export returns the caller's data with bigint fields as numbers", async () => {
    const res = await request(API_URL).get("/users/me/export").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.schemaVersion).toBe(3);
    expect(res.body.user.username).toBe("alice");
    expect(Array.isArray(res.body.places)).toBe(true);
    expect(Array.isArray(res.body.tripLogs)).toBe(true);
    expect(Array.isArray(res.body.media)).toBe(true);
    for (const item of res.body.media) {
      expect(typeof item.fileSizeBytes).toBe("number");
    }
  });

  // privacy.html promises a "complete machine-readable JSON copy" (APP 12
  // access). Topo jobs carry location-bearing footprints, so they must be
  // included in the export. BigInt byte fields (topoJob outputBytes,
  // topoExportJob resultBytes) must serialise via the global replacer without
  // crashing.
  it("GET /users/me/export includes topo jobs, topo exports, topo templates, and notifications (schemaVersion 2)", async () => {
    const res = await request(API_URL).get("/users/me/export").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.schemaVersion).toBe(3);
    expect(Array.isArray(res.body.topoJobs)).toBe(true);
    expect(Array.isArray(res.body.topoExportJobs)).toBe(true);
    expect(Array.isArray(res.body.topoTemplates)).toBe(true);
    expect(Array.isArray(res.body.notifications)).toBe(true);
    for (const job of res.body.topoJobs) {
      // footprint geometry round-trips; byte counts are plain numbers.
      expect(job).toHaveProperty("footprint");
      if (job.outputBytes != null)
        expect(typeof job.outputBytes).toBe("number");
    }
    for (const exportJob of res.body.topoExportJobs) {
      if (exportJob.resultBytes != null)
        expect(typeof exportJob.resultBytes).toBe("number");
    }
  });

  // schemaVersion 3: every section in lib/dataExport.ts reaches the response,
  // and another user appears by username only, never by email.
  it("GET /users/me/export carries every v3 section, with no other user's email", async () => {
    const res = await request(API_URL).get("/users/me/export").set(AUTH);
    expect(res.status).toBe(200);
    for (const section of [
      "placeTypes",
      "customFieldDefs",
      "placeLinks",
      "routes",
      "friendships",
      "blocks",
      "itemSharesGiven",
      "itemSharesReceived",
      "fileSendsSent",
      "fileSendsReceived",
      "devices",
    ]) {
      expect(Array.isArray(res.body[section]), section).toBe(true);
    }
    for (const friendship of res.body.friendships) {
      expect(friendship.requester).not.toHaveProperty("email");
      expect(friendship.addressee).not.toHaveProperty("email");
    }
  });
});
