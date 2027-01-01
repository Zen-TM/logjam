import pino from "pino";
import { getEnv } from "./env";

const env = getEnv();

// Redact paths that could leak place coordinates or names into logs.
// Pino redaction is shallow on nested objects unless the path is exact;
// enumerate every known leak vector for place/trip-log payloads.
export const redactPaths = [
  // Express request body shapes for place/trip endpoints
  "req.body.latitude",
  "req.body.longitude",
  "req.body.name",
  "req.body.altNames",
  "req.body.notes",
  "req.body.gaugeId",
  // A place's points: the names and notes of its abseils and exits, and where
  // they are. The whole list is censored.
  "req.body.points",
  "req.body.coords",
  "req.body.coordinates",
  "req.body.place.latitude",
  "req.body.place.longitude",
  "req.body.place.name",
  "req.body.place.notes",
  "req.body.place.points",
  // FIELD VALUES. A user-authored field LABEL names the thing it describes
  // ("Which slot for the Ranon exit") and its VALUE is whatever they typed, so
  // both are as sensitive as `notes` — and no wildcard above reaches them: the
  // `*.latitude` family matches coordinate KEYS by name, and a field value can
  // be keyed anything at all. The whole object is censored rather than any key
  // inside it, because the keys themselves are user-authored.
  //
  // `foreignFields` is the same data arriving from someone else's place, which
  // makes it a second person's field labels in one user's log line.
  "req.body.fieldValues",
  "req.body.foreignFields",
  "req.body.place.fieldValues",
  "req.body.rows[*].data.fieldValues",
  "req.body.places[*].fieldValues",
  // A definition's LABEL is the user's own words about a place, arriving on a
  // different route: the mobile scrubber censors it, as it is as sensitive as
  // `notes`.
  "req.body.label",
  "req.body.field.label",
  // TRIP TYPES are user-authored tags ("Claustral recon", "with Dad") on the
  // same footing as a label, and a trip attribute's scoping is a list of them.
  "req.body.types",
  "req.body.tripTypes",
  "req.body.trips[*].types",
  // THE SYNC PUSH IS THE PHONE'S ONLY WRITE PATH, and every name, note and
  // field value it has ever sent travels inside `ops[*].fields`, which nothing
  // above reaches. Same defence-in-depth argument as the bulk rows below — no
  // current log site emits this body — applied to the shape that now carries
  // the most user data by far.
  "req.body.ops[*].fields.name",
  "req.body.ops[*].fields.altNames",
  "req.body.ops[*].fields.notes",
  "req.body.ops[*].fields.gaugeId",
  "req.body.ops[*].fields.latitude",
  "req.body.ops[*].fields.longitude",
  "req.body.ops[*].fields.fieldValues",
  "req.body.ops[*].fields.customFields",
  "req.body.ops[*].fields.label",
  "req.body.ops[*].fields.types",
  "req.body.ops[*].fields.tripTypes",
  "req.body.ops[*].fields.displayName",
  "req.body.ops[*].fields.points",
  // Generic wildcards for nested payloads
  "*.latitude",
  "*.longitude",
  "*.coords",
  "*.coordinates",
  // Array-shaped bulk-import/bulk-create payloads carry user-typed place/trip
  // names that the *.latitude wildcard can't reach (it only matches coordinate
  // keys). Unproven hardening: no log site currently emits req.body for these
  // routes (placesBulk/tripLogsBulk/imports log nothing; pino-http omits the
  // body; errorHandler logs safeErrorForLog(err), not the body), but redacting
  // them belt-and-braces guards the mandatory privacy boundary if a future log
  // site ever carries the payload.
  "req.body.rows[*].data.name",
  "req.body.rows[*].data.altNames",
  "req.body.rows[*].data.notes",
  "req.body.rows[*].data.gaugeId",
  "req.body.rows[*].data.points",
  "req.body.rows[*].data.latitude",
  "req.body.rows[*].data.longitude",
  "req.body.trips[*].name",
  "req.body.trips[*].notes",
  "req.body.places[*].name",
  "req.body.places[*].altNames",
  "req.body.places[*].notes",
  "req.body.places[*].gaugeId",
  "req.body.places[*].points",
  "req.body.places[*].latitude",
  "req.body.places[*].longitude",
  "req.body.displayName",
  "req.body.filename",
  // Location search (POST /places/search): the typed text, often the name of
  // a place the user would rather not publish. Body-shaped only, as above.
  "req.body.q",
  // A report's note (POST /reports): the reporter's words about another person.
  "req.body.note",
  // A bug report's answers (POST /bug-reports), which may describe a place.
  "req.body.what",
  "req.body.steps",
  // PLANS: a plan's name and trip types are covered above. A section's title
  // and text, a form's title and questions (their labels, hints and options),
  // and every answer are the group's own words; an answer is often a safety
  // contact, the details of someone who is not a Logjam user at all.
  "req.body.title",
  "req.body.body",
  "req.body.questions",
  "req.body.answers",
  // A plan place's position and a plan route's line, as compare-and-set
  // pairs ({ from, to }), which the coordinate wildcards above can't reach.
  "req.body.position",
  "req.body.geometry",
  // Authorization headers (never log credentials)
  "req.headers.authorization",
  'req.headers["x-fake-sub"]',
  "req.headers.cookie",
];

/**
 * Strip tile URLs and z/x/y tile-index triples from a log message. A web-
 * mercator tile index at the zooms we render (up to z18) localises a map area
 * to ~150 m — an approximate coordinate, which the root AGENTS.md privacy rule
 * forbids in logs. Pino redact paths cannot help with pre-interpolated
 * strings (e.g. fetch errors embedding the request URL), so coordinate-
 * bearing fragments are removed before the message is logged at all.
 */
// A decimal lat/lng pair in free text — "-33.5621, 150.4017", "[150.40,-33.56]"
// and the GeoJSON-ish forms in between. Keyed redaction (redactPaths) cannot
// reach a coordinate that was interpolated into a message before it got here,
// which is exactly what an error string carries. Mirrors COORDINATE_PAIR in
// mobile/src/sentry/scrubEvent.ts — the same rule on the other side of the API.
//
// Four decimal places (~11 m) is the floor: below that the false-positive rate
// on ordinary numbers (timings, versions, ratios) costs more debuggability than
// the ~1 km it would protect. Anything formatted from a real GPS fix has more
// precision than that, not less.
const COORDINATE_PAIR = /-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/g;

export function redactTilePathPatterns(message: string): string {
  return message
    .replace(/\bhttps?:\/\/\S+/gi, "[redacted-url]")
    .replace(COORDINATE_PAIR, "[redacted-coords]")
    .replace(/\b\d+\/\d+\/\d+\b/g, "[redacted-tile]");
}

/**
 * Build a privacy-safe projection of a thrown error for logging.
 *
 * Pino's `redact.paths` only censor STRUCTURED keys (e.g. `req.body.name`); they
 * cannot scrub free text embedded inside an Error's `message`/`stack`. Prisma is
 * the concrete leak vector: a `PrismaClientValidationError` (e.g. a bulk-import
 * row with a wrong-typed field that our hand validators don't cover) renders the
 * FULL query arguments — including place `name`, `latitude`, `longitude`,
 * `notes` — into `err.message` AND `err.stack`. Logging the raw `{ err }` (pino's
 * default Error serializer emits message + stack) would put place names/coords
 * in plaintext logs, violating the root AGENTS.md privacy rule. Guard:
 * api/src/lib/logger.unit.test.ts.
 *
 * So: never log the raw Error. Log only the class name plus a scrubbed message
 * with any rendered argument block removed and URLs/tiles redacted. The stack is
 * dropped entirely (it re-embeds the args); the class name + reqId are enough to
 * locate the throw site. Non-Prisma, coordinate-free errors keep their message
 * intact (matched verbatim by the unit tests).
 */
export function safeErrorForLog(err: unknown): {
  name: string;
  message: string;
} {
  if (!(err instanceof Error)) {
    return { name: "NonError", message: redactTilePathPatterns(String(err)) };
  }
  let message = err.message;
  // Strip Prisma's rendered invocation-argument block. Prisma formats validation
  // /known-request errors as:
  //   Invalid `prisma.place.createMany()` invocation\n\n<reason>\n{ ...args }
  // The trailing `{ ... }` (often multi-line) is the user-supplied data — drop
  // everything from the first brace that starts an args/object render onward.
  const argsBlockIndex = message.search(/\n\s*[{[]/);
  if (argsBlockIndex !== -1) {
    message = `${message.slice(0, argsBlockIndex)}\n[redacted-args]`;
  }
  return {
    name: err.name || "Error",
    message: redactTilePathPatterns(message),
  };
}

/**
 * pino-http request serializer. Logs the PATH ONLY: the query string carries
 * user-typed search terms (`GET /trips?search=` matches place NAMES,
 * `/friends/search?q=` usernames) and pino's `redact.paths` cannot reach inside
 * a URL string, so a full `req.url` would put place names in plaintext access
 * logs — the exact thing the root AGENTS.md privacy rule forbids. Nothing
 * operational needs the query string. Guard:
 * api/src/lib/logger.unit.test.ts.
 */
export function serializeRequestForLog(req: {
  id?: unknown;
  method?: string;
  url?: string;
}): { id: unknown; method: string | undefined; url: string } {
  return {
    id: req.id,
    method: req.method,
    // Deliberately omit body — payloads may contain place names/coords.
    url: String(req.url ?? "").split("?")[0],
  };
}

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: redactPaths,
    censor: "[redacted]",
  },
  base: { env: env.NODE_ENV },
});
