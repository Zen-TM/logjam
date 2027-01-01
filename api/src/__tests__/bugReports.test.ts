import { expect, it } from "vitest";
import request from "supertest";
import { API_URL, ALICE_SUB, as } from "./_actors";

// POST /bug-reports through the real middleware. A dev stack has no GitHub App,
// so a good one ends 204 where the environment has SMTP and SUPPORT_EMAIL, and
// 503 where it has not. Everything else is bugReports.unit.test.ts. Requires
// `make dev`.
//
// Mutation: drop ["/bug-reports", …] from routes/mounts.ts.
it("takes a bug report from someone signed in", async () => {
  const res = await request(API_URL)
    .post("/bug-reports")
    .set(as(ALICE_SUB))
    .send({ surface: "web", what: "The map is blank.", version: "Firefox" });
  expect([204, 503]).toContain(res.status);
});
