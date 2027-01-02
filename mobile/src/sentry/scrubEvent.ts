// Privacy scrubber for crash/error reports (pure — vitest-tested; the Sentry
// binding lives in initSentry.ts).
//
// Mirrors api/src/lib/logger.ts: no place coordinates or names may leave the
// device in a crash report (root AGENTS.md privacy rule; guard:
// mobile/src/sentry/scrubEvent.test.ts). Three layers:
//   1. redactTilePathPatterns semantics — strip URLs, decimal lat/lng pairs
//      and z/x/y tile triples from every free-text field (a tile index at z18
//      localises to ~150 m).
//   2. safeErrorForLog semantics — drop stack-embedded argument blocks from
//      exception messages.
//   3. Structured-key redaction — censor coordinate/name-shaped keys anywhere
//      in breadcrumb data, extra, or contexts (parallel to logger.ts
//      redactPaths, but recursive because Sentry payloads are free-form).
//
// The scrubber guards crash reports before Sentry init runs (ADR 0004; guard:
// mobile/src/sentry/scrubEvent.test.ts).

// A decimal lat/lng pair in free text — "-33.5621, 150.4017", "[150.40,-33.56]"
// and the GeoJSON-ish forms in between. Keyed redaction (SENSITIVE_KEYS) cannot
// reach a coordinate that was interpolated into a message before it got here,
// and console.log/warn arrive as breadcrumbs through this same filter, so this
// is the only layer standing between an interpolated fix and Sentry.
//
// Four decimal places (~11 m) is the floor: below that the false-positive rate
// on ordinary numbers (timings, versions, ratios) costs more debuggability than
// the ~1 km it would protect. Anything Logjam GPS formats from a real GPS fix has
// more precision than that, not less.
const COORDINATE_PAIR = /-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/g;

const NUMERIC_COORDINATE = /^-?\d{1,3}\.\d{4,}$/;

export function redactTilePathPatterns(message: string): string {
  return (
    message
      .replace(/\bhttps?:\/\/\S+/gi, "[redacted-url]")
      // The sign-in redirect (`logjam://auth?code=...`) and any JWT: an ID,
      // access or refresh token, or an authorization code, must not leave the
      // phone in a crash report (Guard: scrubEvent.test.ts).
      .replace(/\blogjam(?:dev)?:\/\/\S+/gi, "[redacted-url]")
      // A native error names the bare path, spaces and all, so everything after
      // its root goes, before the next line ends a `file:` URI at its first space
      // (Guard: scrubEvent.test.ts).
      .replace(/\/(?:data|storage|sdcard|var\/mobile)\/.*/g, "[redacted-path]")
      // A file-system error embeds the URI it failed on, and an exported
      // file's URI ends in the place's name (Guard: scrubEvent.test.ts).
      .replace(/\b(?:content|file):\/\/\S+/gi, "[redacted-url]")
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted-token]")
      .replace(COORDINATE_PAIR, "[redacted-coords]")
      .replace(/\b\d+\/\d+\/\d+\b/g, "[redacted-tile]")
  );
}

/** Drop a rendered argument/object block from an error message (Prisma-style
 * multi-line `{ ... }` renders re-embed user data). */
export function stripArgsBlock(message: string): string {
  const argsBlockIndex = message.search(/\n\s*[{[]/);
  if (argsBlockIndex !== -1) {
    return `${message.slice(0, argsBlockIndex)}\n[redacted-args]`;
  }
  return message;
}

export function scrubMessage(message: string): string {
  return redactTilePathPatterns(stripArgsBlock(message));
}

// Keys whose values could carry place coordinates or names. Mirrors the
// intent of logger.ts redactPaths; matched case-insensitively at any depth.
export const SENSITIVE_KEYS = new Set([
  // The token revoke call sends an opaque `token` (a Cognito refresh token has
  // no `eyJ` prefix for the JWT pattern to catch).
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
  // A report's free-text note about a place or a person (POST /reports).
  "note",
  "gaugeid",
  // Generic free-text keys: a place, trip or media caption can reach a payload
  // under any of these. Tracing is off, so no span `description` is lost.
  "description",
  "summary",
  "comment",
  "title",
  "displayname",
  // User-authored field LABELS and values ("permit number", "water level") are
  // as sensitive as notes. `fieldvalues` also carries the seven grade
  // attributes, so this one key now covers everything a place records about
  // itself.
  "fieldvalues",
  "customfields",
  "foreignfields",
  "fielddefssnapshot",
  // Trip types are user-authored tags, and a trip attribute's scoping is a
  // list of them. `types` is a generic key and will over-censor now and then;
  // over-censoring is the safe direction for a crash report.
  "types",
  "triptypes",
  // Names a place can sit under when a caller invents its own key: a deny-list
  // cannot enumerate them all, so these are the ones the app's
  // own models use. `position` is a numeric {x, y} fix on a map marker.
  "placename",
  "label",
  "tag",
  "tags",
  "address",
  "region",
  "bbox",
  "slug",
  "position",
  // What the user typed into search: often the name of a place they would
  // rather not publish (ADR 0034). `q` is the body of POST /places/search.
  "q",
  "query",
  // A trip plan (`plans/plansCache.ts`): a section's text, a form's questions
  // and labels, people's answers (phone numbers, medical notes), and a plan
  // route's line, whose numbers no free-text pattern catches.
  "body",
  "questions",
  "answers",
  "points",
  "authorization",
  "cookie",
  // Sign-in: tokens, the authorization code and its PKCE verifier.
  "idtoken",
  "accesstoken",
  "refreshtoken",
  "id_token",
  "access_token",
  "refresh_token",
  "code",
  "code_verifier",
  "codeverifier",
]);

const MAX_DEPTH = 8;

/** Recursively censor sensitive keys and scrub string values in a free-form
 * payload (breadcrumb data / extra / contexts). Returns a new structure. */
export function scrubStructure(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[redacted-depth]";
  if (typeof value === "string") return redactTilePathPatterns(value);
  // A coordinate under a key nobody listed ({x: 150.40171, y: -33.5621}): the
  // same four-decimal floor as COORDINATE_PAIR, one half at a time.
  if (typeof value === "number") {
    return NUMERIC_COORDINATE.test(String(value)) ? "[redacted-coords]" : value;
  }
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    return value.map((item) => scrubStructure(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      result[key] = "[redacted]";
    } else {
      result[key] = scrubStructure(val, depth + 1);
    }
  }
  return result;
}

// Minimal structural types for the slices of a Sentry event we touch — no
// @sentry import so this stays pure and testable. All-optional and free of
// index signatures so Sentry's own Event/Breadcrumb types satisfy them
// structurally.
export type ScrubbableBreadcrumb = {
  message?: string;
  category?: string;
  data?: { [key: string]: unknown };
};

// The frame fields that can carry user data: a bundle path (a full http:// URL
// under Metro), the source line an error was thrown from, and `vars` — local
// variables, which are exactly where a coordinate would be sitting. Spelled
// out rather than an index signature so Sentry's own StackFrame satisfies it.
export type ScrubbableStackFrame = {
  filename?: string;
  abs_path?: string;
  module?: string;
  function?: string;
  context_line?: string;
  pre_context?: string[];
  post_context?: string[];
  vars?: { [key: string]: unknown };
};

export type ScrubbableEvent = {
  message?: string;
  exception?: {
    values?: {
      type?: string;
      value?: string;
      stacktrace?: { frames?: ScrubbableStackFrame[] };
    }[];
  };
  breadcrumbs?: ScrubbableBreadcrumb[];
  request?: unknown;
  extra?: { [key: string]: unknown };
  contexts?: { [key: string]: unknown };
  tags?: { [key: string]: unknown };
  transaction?: string;
  logentry?: { message?: string; params?: unknown };
  user?: unknown;
};

/**
 * Scrub a Sentry event in place-of (returns a modified copy of the fields we
 * touch). Wire as `beforeSend`.
 */
export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const scrubbed: ScrubbableEvent = { ...event };
  if (typeof scrubbed.message === "string") {
    scrubbed.message = scrubMessage(scrubbed.message);
  }
  if (scrubbed.exception?.values) {
    scrubbed.exception = {
      ...scrubbed.exception,
      values: scrubbed.exception.values.map((v) => ({
        ...v,
        ...(typeof v.value === "string" && { value: scrubMessage(v.value) }),
        // Frames are free-form enough to deserve the recursive walk: bundle
        // paths, the throwing source line, and `vars` all land here untouched
        // by the message-level scrub above.
        ...(v.stacktrace && {
          stacktrace: scrubStructure(v.stacktrace) as typeof v.stacktrace,
        }),
      })),
    };
  }
  if (scrubbed.breadcrumbs) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs.map((crumb) =>
      scrubBreadcrumb(crumb),
    );
  }
  // Request payloads can embed full URLs (tile paths) — drop wholesale.
  if ("request" in scrubbed) delete scrubbed.request;
  // The device user is identified server-side by their token; crash reports
  // need no identity beyond the anonymous install (sendDefaultPii is false,
  // but drop defensively).
  if ("user" in scrubbed) delete scrubbed.user;
  if (scrubbed.extra) {
    scrubbed.extra = scrubStructure(scrubbed.extra) as Record<string, unknown>;
  }
  if (scrubbed.contexts) {
    scrubbed.contexts = scrubStructure(scrubbed.contexts) as Record<
      string,
      unknown
    >;
  }
  if (scrubbed.tags) {
    scrubbed.tags = scrubStructure(scrubbed.tags) as Record<string, unknown>;
  }
  if (typeof scrubbed.transaction === "string") {
    scrubbed.transaction = scrubMessage(scrubbed.transaction);
  }
  if (scrubbed.logentry) {
    scrubbed.logentry = {
      ...scrubbed.logentry,
      ...(typeof scrubbed.logentry.message === "string" && {
        message: scrubMessage(scrubbed.logentry.message),
      }),
      ...("params" in scrubbed.logentry && {
        params: scrubStructure(scrubbed.logentry.params),
      }),
    };
  }
  return scrubbed as E;
}

/**
 * Scrub a single breadcrumb. Wire as `beforeBreadcrumb`. Network breadcrumbs
 * (fetch/xhr) carry request URLs — scrubbed like everything else; the URL
 * itself becomes [redacted-url] so timing/status survive but paths don't.
 */
export function scrubBreadcrumb<B extends ScrubbableBreadcrumb>(crumb: B): B {
  const scrubbed: ScrubbableBreadcrumb = { ...crumb };
  if (typeof scrubbed.message === "string") {
    scrubbed.message = scrubMessage(scrubbed.message);
  }
  if (scrubbed.data) {
    scrubbed.data = scrubStructure(scrubbed.data) as Record<string, unknown>;
  }
  return scrubbed as B;
}
