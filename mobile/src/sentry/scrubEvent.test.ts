import { describe, it, expect } from "vitest";
import {
  SENSITIVE_KEYS,
  redactTilePathPatterns,
  stripArgsBlock,
  scrubMessage,
  scrubStructure,
  scrubEvent,
  scrubBreadcrumb,
} from "./scrubEvent";

describe("redactTilePathPatterns", () => {
  it("strips URLs", () => {
    expect(
      redactTilePathPatterns(
        "failed to fetch https://example.com/tiles/12/2456/1578.png now",
      ),
    ).toBe("failed to fetch [redacted-url] now");
  });

  it("strips bare z/x/y tile triples", () => {
    expect(redactTilePathPatterns("tile 12/2456/1578 missing")).toBe(
      "tile [redacted-tile] missing",
    );
  });

  it("leaves ordinary text alone", () => {
    expect(redactTilePathPatterns("plain error message")).toBe(
      "plain error message",
    );
  });

  // The consent sheet promises reports are "scrubbed of place names and
  // coordinates". Keyed redaction can only reach a coordinate that is still a
  // field; once it has been interpolated into a message (or a console line,
  // which Sentry captures as a breadcrumb through this same filter) this
  // pattern is the whole promise.
  it("strips a plain-text lat/lng pair", () => {
    expect(redactTilePathPatterns("no fix near -33.5621, 150.4017 yet")).toBe(
      "no fix near [redacted-coords] yet",
    );
  });

  it("strips a bracketed lng/lat pair with no space", () => {
    expect(redactTilePathPatterns("bbox [150.40171,-33.56213] empty")).toBe(
      "bbox [[redacted-coords]] empty",
    );
  });

  it("leaves low-precision number pairs alone", () => {
    // ~1 km at three decimals, and the false-positive cost on timings/ratios
    // is what buys the four-decimal floor.
    expect(redactTilePathPatterns("took 1.25, 3.75 s")).toBe(
      "took 1.25, 3.75 s",
    );
  });
});

describe("stripArgsBlock", () => {
  it("drops a rendered args block", () => {
    const msg =
      "Invalid invocation\n\n{ name: 'Secret Place', latitude: -33.7 }";
    expect(stripArgsBlock(msg)).toBe("Invalid invocation\n[redacted-args]");
  });

  it("keeps a message with no args block", () => {
    expect(stripArgsBlock("simple failure")).toBe("simple failure");
  });
});

describe("scrubStructure", () => {
  it("censors coordinate and name keys at any depth", () => {
    const input = {
      place: { name: "Secret", latitude: -33.7, longitude: 150.3, safe: "ok" },
      list: [{ notes: "private", gaugeId: "210001", other: 1 }],
    };
    expect(scrubStructure(input)).toEqual({
      place: {
        name: "[redacted]",
        latitude: "[redacted]",
        longitude: "[redacted]",
        safe: "ok",
      },
      list: [{ notes: "[redacted]", gaugeId: "[redacted]", other: 1 }],
    });
  });

  // Mutation that turns it red: delete `points` from SENSITIVE_KEYS.
  it("censors a place's points, names, notes and positions", () => {
    const points = [
      { name: "Abseil 1", note: "tree", latitude: -33.7, longitude: 150.3 },
    ];
    expect(scrubStructure({ place: { points } })).toEqual({
      place: { points: "[redacted]" },
    });
  });

  // `fieldValues` holds type-specific values (grades included) and
  // `foreignFields` holds another user's labels and values on copy. A crash
  // report carrying either would leak private field data.
  it("censors a place's own field values and what arrived on a copy", () => {
    const input = {
      place: {
        fieldValues: { v_grade: 4, permit_number: "NP-1234" },
        foreignFields: [{ key: "water", label: "Water level", value: "high" }],
        fieldDefsSnapshot: [{ key: "water", label: "Water level" }],
        placeTypeId: "type-1",
      },
      trip: { customFields: { party: 3 } },
    };
    expect(scrubStructure(input)).toEqual({
      place: {
        fieldValues: "[redacted]",
        foreignFields: "[redacted]",
        fieldDefsSnapshot: "[redacted]",
        // Not sensitive: an id names a category, not a place.
        placeTypeId: "type-1",
      },
      trip: { customFields: "[redacted]" },
    });
  });

  // Mutation that turns this red: delete any of the four keys from
  // SENSITIVE_KEYS in scrubEvent.ts.
  it("censors generic free-text keys", () => {
    const input = { description: "d", summary: "s", comment: "c", title: "t" };
    expect(scrubStructure(input)).toEqual({
      description: "[redacted]",
      summary: "[redacted]",
      comment: "[redacted]",
      title: "[redacted]",
    });
  });

  // The user-written values of a cached plan's write-up, places, ways, forms
  // and answers (GET /plans/:id, made up here) leave as "[redacted]". Not
  // covered: a media item's `filename` and `metadata.bbox` (a plan's photos
  // and files), which no key catches anywhere in mobile, plan or not.
  // Mutation that turns this red: delete `body`, `questions`, `answers` or
  // `points` from SENSITIVE_KEYS.
  it("censors a trip plan's write-up, places, ways, forms and answers", () => {
    const secrets = [
      "Wollemi slot trip",
      "Meet at the locked gate",
      "Emergency contact",
      "0400 000 000",
      "Hidden pool",
      "Exit gully",
      "Bring a wetsuit",
      "Abseil",
      "151.234567",
      "-33.456789",
    ];
    const plan = {
      id: "plan-1",
      name: "Wollemi slot trip",
      tripTypes: ["Abseil"],
      sections: [
        { id: "s1", title: "Overview", body: "Meet at the locked gate" },
      ],
      places: [
        {
          id: "p1",
          name: "Hidden pool",
          latitude: -33.456789,
          longitude: 151.234567,
          notes: "Bring a wetsuit",
        },
      ],
      routes: [
        {
          id: "r1",
          name: "Exit gully",
          points: [
            [151.234567, -33.456789],
            [151.24, -33.46],
          ],
        },
      ],
      forms: [
        {
          id: "form-1",
          title: "Safety contacts",
          questions: [{ id: "q1", kind: "phone", label: "Emergency contact" }],
          myAnswer: { answers: { q1: "0400 000 000" } },
          answers: [{ user: { id: "u2" }, answers: { q1: "0400 000 000" } }],
        },
      ],
    };
    const scrubbed = JSON.stringify(scrubStructure({ plan }));
    for (const secret of secrets) expect(scrubbed).not.toContain(secret);
    // Ids survive: they are what a report needs to be any use.
    expect(scrubbed).toContain("form-1");
  });

  it("scrubs URLs inside string values", () => {
    expect(
      scrubStructure({ url: "https://api.logjam.earth/places/abc" }),
    ).toEqual({
      url: "[redacted-url]",
    });
  });

  it("is case-insensitive on keys", () => {
    expect(scrubStructure({ Name: "x", LATITUDE: 1 })).toEqual({
      Name: "[redacted]",
      LATITUDE: "[redacted]",
    });
  });

  it("caps recursion depth", () => {
    type Nested = { child?: Nested };
    const deep: Nested = {};
    let cursor = deep;
    for (let i = 0; i < 20; i++) {
      cursor.child = {};
      cursor = cursor.child;
    }
    // Must not throw; deep tail is truncated
    expect(JSON.stringify(scrubStructure(deep))).toContain("[redacted-depth]");
  });
});

describe("scrubEvent", () => {
  it("scrubs message, exception values, and drops request + user", () => {
    const event = {
      message: "fetch https://cdn.example.com/master/hydro/12/24/13.pbf failed",
      exception: {
        values: [
          { type: "Error", value: "Invalid input\n{ name: 'Hidden Place' }" },
        ],
      },
      request: { url: "https://api.logjam.earth/places" },
      user: { id: "abc" },
      extra: { latitude: -33.7, harmless: true },
    };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.message).toBe("fetch [redacted-url] failed");
    expect(scrubbed.exception!.values![0].value).toBe(
      "Invalid input\n[redacted-args]",
    );
    expect(scrubbed).not.toHaveProperty("request");
    expect(scrubbed).not.toHaveProperty("user");
    expect(scrubbed.extra).toEqual({ latitude: "[redacted]", harmless: true });
  });

  it("scrubs breadcrumbs attached to an event", () => {
    const event = {
      breadcrumbs: [
        {
          category: "fetch",
          message: "GET https://api.logjam.earth/places/xyz 200",
          data: {
            url: "https://api.logjam.earth/places/xyz",
            status_code: 200,
          },
        },
      ],
    };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.breadcrumbs![0].message).toBe("GET [redacted-url] 200");
    expect(scrubbed.breadcrumbs![0].data).toEqual({
      url: "[redacted-url]",
      status_code: 200,
    });
  });

  it("scrubs exception stack frames", () => {
    const event = {
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                {
                  filename:
                    "http://10.0.2.2:8081/index.bundle?platform=android",
                  function: "recordFix",
                  context_line: "log(`fix at -33.56213, 150.40171`)",
                  vars: { name: "Hidden Place", latitude: -33.7, count: 2 },
                },
              ],
            },
          },
        ],
      },
    };
    const frame =
      scrubEvent(event).exception!.values![0].stacktrace!.frames![0];
    expect(frame.filename).toBe("[redacted-url]");
    expect(frame.function).toBe("recordFix");
    expect(frame.context_line).toBe("log(`fix at [redacted-coords]`)");
    expect(frame.vars).toEqual({
      name: "[redacted]",
      latitude: "[redacted]",
      count: 2,
    });
  });

  it("passes through an event with none of the scrubbable fields", () => {
    const event = { message: undefined };
    expect(scrubEvent(event)).toEqual({ message: undefined });
  });
});

describe("scrubBreadcrumb", () => {
  it("scrubs message and data", () => {
    const crumb = {
      category: "xhr",
      message: "tile 14/9821/6032 load",
      data: { name: "Secret Place" },
    };
    const scrubbed = scrubBreadcrumb(crumb);
    expect(scrubbed.message).toBe("tile [redacted-tile] load");
    expect(scrubbed.data).toEqual({ name: "[redacted]" });
  });
});

describe("a forecast request", () => {
  // Mutation that turns it red: narrow the URL pattern in `redactTilePathPatterns`
  // so a query string survives. The request holds the 0.1° cell (ADR 0038).
  it("reaches a breadcrumb as [redacted-url], cell and all", () => {
    const url =
      "https://api.open-meteo.com/v1/forecast?latitude=-33.6&longitude=150.4&elevation=600";
    const crumb = scrubBreadcrumb({
      category: "xhr",
      message: `GET ${url}`,
      data: { url, status_code: 200 },
    });
    expect(JSON.stringify(crumb)).not.toContain("open-meteo");
    expect(JSON.stringify(crumb)).not.toContain("150.4");
    expect(crumb.message).toBe("GET [redacted-url]");
  });
});

describe("a file-system error from an export", () => {
  // Mutation that turns it red: drop the `content|file` pattern from
  // `redactTilePathPatterns`, and the place's name in the URI reaches Sentry.
  it("reaches a breadcrumb without the exported file's URI", () => {
    const uri =
      "content://com.android.externalstorage.documents/tree/primary%3ADownload/document/primary%3ADownload%2FSecret%20Falls.gpx";
    const crumb = scrubBreadcrumb({
      category: "console",
      message: `Location '${uri}' isn't writable. file:///data/user/0/au.logjam/cache/Secret%20Falls.gpx`,
    });
    expect(JSON.stringify(crumb)).not.toContain("Secret");
    expect(JSON.stringify(crumb)).not.toContain("externalstorage");
    expect(crumb.message).toBe(
      "Location '[redacted-url] isn't writable. [redacted-url]",
    );
  });

  // Mutation that turns it red: drop the bare-path pattern, or end it at the
  // first space, and the file's name reaches Sentry.
  it("reaches a report without a native error's bare path", () => {
    const message =
      "Unable to delete file: /data/user/0/earth.logjam.gps/cache/Secret Falls.gpx";
    const event = scrubEvent({ exception: { values: [{ value: message }] } });
    expect(event.exception?.values?.[0]?.value).toBe(
      "Unable to delete file: [redacted-path]",
    );
    // Mutation: move the bare-path pattern below the `content|file` one.
    expect(
      scrubBreadcrumb({
        message: "Can't read file:///data/user/0/cache/Secret Falls.gpx",
      }).message,
    ).toBe("Can't read [redacted-url]");
  });
});

describe("the typed search query", () => {
  // Mutation that turns it red: drop "q" or "query" from SENSITIVE_KEYS.
  it("never reaches a breadcrumb or an event", () => {
    const crumb = scrubBreadcrumb({
      category: "console",
      data: { arguments: [{ q: "Secret Canyon", limit: 8 }] },
    });
    expect(JSON.stringify(crumb)).not.toContain("Secret Canyon");
    const event = scrubEvent({ extra: { search: { query: "Secret Canyon" } } });
    expect(JSON.stringify(event)).not.toContain("Secret Canyon");
  });
});

describe("a NSW tile the server does not hold", () => {
  // The line MapLibre Native logs on a device, as LogManager hands it to the
  // console, with a made-up tile.
  const line =
    "MapLibre Native [ERROR] [Mbgl] {RenderThread 40}[Style]: Failed to load " +
    "tile 15/29861/19406=>16 for source nsw-base: HTTP status code 410";

  // Mutation: drop the tile triple rule, and where the map was looking leaves
  // the phone to within a kilometre.
  it("reaches a breadcrumb without which tile it was", () => {
    const crumb = scrubBreadcrumb({
      category: "console",
      message: line,
      data: { arguments: [line], logger: "console" },
    });
    expect(JSON.stringify(crumb)).not.toMatch(/29861|19406/);
    expect(crumb.message).toContain("tile [redacted-tile]=>16 for source");
  });
});

describe("scrubMessage", () => {
  it("applies both args-block and URL/tile redaction", () => {
    const msg = "failed https://x.test/a/1/2/3\n{ latitude: -33 }";
    expect(scrubMessage(msg)).toBe("failed [redacted-url]\n[redacted-args]");
  });
});

// Mutation: delete the JWT or custom-scheme replace in redactTilePathPatterns,
// or a token key from SENSITIVE_KEYS.
describe("sign-in secrets", () => {
  const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJl";

  it("strips a token from free text", () => {
    expect(redactTilePathPatterns(`refresh failed for ${jwt}`)).toBe(
      "refresh failed for [redacted-token]",
    );
  });

  it("strips the redirect that carries the authorization code", () => {
    expect(
      redactTilePathPatterns("opened logjam://auth?code=abc&state=xyz"),
    ).toBe("opened [redacted-url]");
    expect(redactTilePathPatterns("logjamdev://auth?code=abc")).toBe(
      "[redacted-url]",
    );
  });

  it("censors token keys in structured data", () => {
    expect(
      scrubStructure({
        idToken: jwt,
        refresh_token: "r",
        params: { code: "c", code_verifier: "v" },
      }),
    ).toEqual({
      idToken: "[redacted]",
      refresh_token: "[redacted]",
      params: { code: "[redacted]", code_verifier: "[redacted]" },
    });
  });

  // Mutation: drop "token" from SENSITIVE_KEYS: the revoke call's body is
  // {token, client_id} and an opaque refresh token has no eyJ prefix.
  it("censors the revoke call's opaque token", () => {
    expect(
      scrubStructure({ token: "opaque-refresh", client_id: "client" }),
    ).toEqual({ token: "[redacted]", client_id: "client" });
  });
});

// Every key the scrubber censors, written out here so that deleting one from
// SENSITIVE_KEYS fails this test instead of passing unnoticed (a test that
// iterated the exported set would shrink with it). Adding a key to the set
// fails the equality check until it is listed here too.
// Mutation that turns it red: delete any key from SENSITIVE_KEYS, or add one
// without listing it here.
const CENSORED_KEYS = [
  "token",
  "latitude",
  "longitude",
  "lat",
  "lng",
  "lon",
  "coords",
  "coordinates",
  "name",
  "altnames",
  "notes",
  "note",
  "gaugeid",
  "description",
  "summary",
  "comment",
  "title",
  "displayname",
  "fieldvalues",
  "customfields",
  "foreignfields",
  "fielddefssnapshot",
  "types",
  "triptypes",
  "placename",
  "label",
  "tag",
  "tags",
  "address",
  "region",
  "bbox",
  "slug",
  "position",
  "q",
  "query",
  "body",
  "questions",
  "answers",
  "points",
  "authorization",
  "cookie",
  "idtoken",
  "accesstoken",
  "refreshtoken",
  "id_token",
  "access_token",
  "refresh_token",
  "code",
  "code_verifier",
  "codeverifier",
];

describe("the censored key set", () => {
  it("is exactly the list this test carries", () => {
    expect([...SENSITIVE_KEYS].sort()).toEqual([...CENSORED_KEYS].sort());
  });

  it.each(CENSORED_KEYS)("censors %s", (key) => {
    expect(scrubStructure({ [key]: "Secret Falls" })).toEqual({
      [key]: "[redacted]",
    });
  });
});

describe("a coordinate under a key nobody listed", () => {
  // Mutation that turns it red: drop the numeric branch in scrubStructure.
  it("is redacted as a number, alone or in a pair of fields", () => {
    const out = JSON.stringify(
      scrubStructure({
        marker: { x: 150.40171234, y: -33.5621234 },
        pair: [150.40171234, -33.5621234],
        zoom: 12.5,
        status: 200,
        elapsedMs: 1234.5,
      }),
    );
    expect(out).not.toContain("150.4017");
    expect(out).not.toContain("33.562");
    expect(out).toContain('"zoom":12.5');
    expect(out).toContain('"status":200');
    expect(out).toContain('"elapsedMs":1234.5');
  });
});

describe("event fields beyond message and extra", () => {
  // Mutation that turns it red: drop the `contexts` scrub in scrubEvent.
  it("censors contexts", () => {
    const out = scrubEvent({
      contexts: {
        place: { name: "Secret Falls", latitude: -33.7 },
        app: { build: "12" },
      },
    });
    expect(JSON.stringify(out)).not.toContain("Secret Falls");
    expect(out.contexts).toEqual({
      place: { name: "[redacted]", latitude: "[redacted]" },
      app: { build: "12" },
    });
  });

  // Mutation that turns it red: drop the `tags`, `transaction` or `logentry`
  // scrub in scrubEvent.
  it("scrubs tags, the transaction name and the log entry", () => {
    const out = scrubEvent({
      tags: { place: "https://x.test/places/secret-falls", build: "12" },
      transaction: "GET https://x.test/secret-falls at -33.5621, 150.4017",
      logentry: {
        message: "opened https://x.test/p/secret-falls",
        params: [{ placeName: "Secret Falls", n: 2 }],
      },
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain("secret-falls");
    expect(text).not.toContain("Secret Falls");
    expect(text).not.toContain("150.4017");
    expect(out.tags).toEqual({ place: "[redacted-url]", build: "12" });
  });

  // The deny-list cannot know a key nobody has written yet: a place name
  // under an invented key survives. It matters little today (the app sets no
  // extra, context or tag itself), and this pins the limit so that changing it
  // is a decision.
  it("does not catch a place name under a key it has never heard of", () => {
    const out = scrubEvent({ extra: { someNewKey: "Secret Falls" } });
    expect(JSON.stringify(out)).toContain("Secret Falls");
  });
});
