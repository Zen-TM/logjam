import {
  isHttpUrl,
  SOURCE_LABEL_MAX,
  SOURCE_URL_MAX,
  SOURCES_MAX,
  t,
} from "@logjam/shared";
import type { PlaceFieldRole } from "./placeColumns";
import { GRADE_RANGES } from "./placeColumns";

export type ParseOk<T> = { ok: true; value: T };
export type ParseFail = { ok: false; reason: MismatchKind; raw: string };
export type ParseResult<T> = ParseOk<T> | ParseFail;

export type MismatchKind =
  | "decimalInInt"
  | "outOfRange"
  | "scaleMismatch"
  | "nonNumeric"
  | "unparsableArray"
  | "unparsableJson"
  | "booleanish"
  | "mixedTypes"
  | "emptyDominant";

export function parseFloatStrict(
  raw: string,
  role?: PlaceFieldRole,
): ParseResult<number> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: NaN }; // empty = no value, caller handles
  const n = Number(trimmed);
  if (isNaN(n)) return { ok: false, reason: "nonNumeric", raw };
  // Decimal fields with a declared range (e.g. quality 1-5) are range-checked
  // like the integer grades; fields without a range entry pass through.
  const range = role ? GRADE_RANGES[role] : undefined;
  if (range) {
    const [min, max] = range;
    if (n < min || n > max) {
      if (n > max && n <= max * 2) {
        return { ok: false, reason: "scaleMismatch", raw };
      }
      return { ok: false, reason: "outOfRange", raw };
    }
  }
  return { ok: true, value: n };
}

export function parseIntStrict(
  raw: string,
  role: PlaceFieldRole,
): ParseResult<number> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: NaN };

  const n = Number(trimmed);
  if (isNaN(n)) {
    // Check booleanish
    const lower = trimmed.toLowerCase();
    if (["yes", "no", "true", "false", "y", "n"].includes(lower)) {
      return { ok: false, reason: "booleanish", raw };
    }
    return { ok: false, reason: "nonNumeric", raw };
  }
  if (!Number.isInteger(n)) {
    return { ok: false, reason: "decimalInInt", raw };
  }
  const range = GRADE_RANGES[role];
  if (range) {
    const [min, max] = range;
    if (n < min || n > max) {
      // Check if values suggest scale mismatch (e.g. 1-10 data in 1-5 field)
      if (n > max && n <= max * 2) {
        return { ok: false, reason: "scaleMismatch", raw };
      }
      return { ok: false, reason: "outOfRange", raw };
    }
  }
  return { ok: true, value: n };
}

// Degrees minutes seconds with a hemisphere letter or a leading minus: 33°44'00"S,
// 33° 33' 33.12" S, 33 44 00 S. Null when the text isn't DMS.
export function parseDms(raw: string): number | null {
  const match = raw
    .trim()
    .match(/^(-?)(\d+)[°\s]+(\d+)['′\s]+(\d+(?:\.\d+)?)["″\s]*([NSEWnsew]?)$/);
  if (!match) return null;
  const [, sign, deg, min, sec, dir] = match;
  if (Number(min) >= 60 || Number(sec) >= 60) return null;
  const decimal = Number(deg) + Number(min) / 60 + Number(sec) / 3600;
  return sign === "-" || "SsWw".includes(dir || "-") ? -decimal : decimal;
}

export function parseLatLng(raw: string): ParseResult<number> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: NaN };

  // Decimal degrees — happy path; a lone comma between digits is a decimal
  // comma (-33,5603), as a semicolon-separated export writes it.
  const n = Number(
    /^-?\d+,\d+$/.test(trimmed) ? trimmed.replace(",", ".") : trimmed,
  );
  if (!isNaN(n)) return { ok: true, value: n };

  const dms = parseDms(trimmed);
  if (dms !== null) return { ok: true, value: dms };
  return { ok: false, reason: "nonNumeric", raw };
}

// Parses altNames from various formats:
// - comma-separated: "Gobsmacker, Bubble Bath"
// - semicolon-separated: "Gobsmacker; Bubble Bath"
// - JSON object: {"alternative_names": ["Gobsmacker"]}
// - JSON array: ["Gobsmacker"]
export function parseAltNames(raw: string): ParseResult<string[]> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: [] };

  // Try JSON object
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const names =
        obj["alternative_names"] ??
        obj["altNames"] ??
        obj["alt_names"] ??
        obj["names"];
      if (Array.isArray(names)) {
        return { ok: true, value: names.map(String).filter(Boolean) };
      }
    } catch {
      return { ok: false, reason: "unparsableJson", raw };
    }
  }

  // Try JSON array
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed) as unknown[];
      if (Array.isArray(arr)) {
        return { ok: true, value: arr.map(String).filter(Boolean) };
      }
    } catch {
      return { ok: false, reason: "unparsableArray", raw };
    }
  }

  // Semicolon-separated
  if (trimmed.includes(";")) {
    return {
      ok: true,
      value: trimmed
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }

  // Comma-separated (default)
  return {
    ok: true,
    value: trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

function extractSourceLabelFromUrl(url: URL): string {
  const host = url.hostname.replace(/^www\./, "");
  const firstLabel = host.split(".")[0];
  return firstLabel || host;
}

function tryParseUrl(s: string): URL | null {
  try {
    return new URL(s);
  } catch {
    // fall through to scheme-less attempt
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(s)) {
    try {
      return new URL("https://" + s);
    } catch {
      return null;
    }
  }
  return null;
}

// Parses sources from various formats:
// - JSON object {label: url, ...} (url may be null)
// - JSON [[label, url], ...]
// - JSON [{label, url}, ...]
// - Newline or comma-separated tokens: URLs get hostname-derived labels,
//   plain text becomes a name-only source with empty URL.
export function parseSources(raw: string): ParseResult<[string, string][]> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: [] };

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error();
      }
      const result: [string, string][] = [];
      for (const [key, value] of Object.entries(obj)) {
        const label = key.trim();
        if (!label) continue;
        const url = typeof value === "string" ? value : "";
        result.push([label, url]);
      }
      return { ok: true, value: result };
    } catch {
      return { ok: false, reason: "unparsableJson", raw };
    }
  }

  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed) as unknown[];
      if (!Array.isArray(arr)) throw new Error();
      const result: [string, string][] = [];
      for (const item of arr) {
        if (Array.isArray(item) && item.length >= 1) {
          result.push([String(item[0] ?? ""), String(item[1] ?? "")]);
        } else if (typeof item === "object" && item !== null) {
          const obj = item as Record<string, unknown>;
          const label = String(obj["label"] ?? obj["name"] ?? "");
          const url = String(obj["url"] ?? obj["link"] ?? obj["href"] ?? "");
          result.push([label, url]);
        }
      }
      return { ok: true, value: result };
    } catch {
      return { ok: false, reason: "unparsableJson", raw };
    }
  }

  const sep = trimmed.includes("\n") ? "\n" : ",";
  const tokens = trimmed
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
  const result: [string, string][] = [];
  for (const token of tokens) {
    const url = tryParseUrl(token);
    if (url) {
      result.push([extractSourceLabelFromUrl(url), token]);
    } else {
      result.push([token, ""]);
    }
  }
  return { ok: true, value: result };
}

/** A link as typed with no scheme ("example.org/x") made https, else null. */
function asWebLink(url: string): string | null {
  if (isHttpUrl(url)) return url;
  // "name:" is a scheme, "host:8080" is not.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url)) return null;
  try {
    const link = `https://${url}`;
    const { hostname, username } = new URL(link);
    // A username is an email address.
    return hostname.includes(".") && !username ? link : null;
  } catch {
    return null;
  }
}

/**
 * Parsed sources cut to what the API takes (`sourceRowsError`'s limits), with
 * a line for each thing changed that the user would miss: one bad link must
 * not cost the row its place.
 */
export function fitSources(pairs: [string, string][]): {
  sources: [string, string][];
  warnings: string[];
} {
  const warnings: string[] = [];
  const sources = pairs.flatMap(([label, raw]): [string, string][] => {
    const typed = raw.trim();
    let url = typed && asWebLink(typed);
    if (url === null) {
      warnings.push(t`Source link "${typed}" isn't a web address — left empty`);
      url = "";
    } else if (url.length > SOURCE_URL_MAX) {
      warnings.push(
        t`A source's link is over ${SOURCE_URL_MAX} characters — left empty`,
      );
      url = "";
    }
    if (label.length > SOURCE_LABEL_MAX) {
      warnings.push(
        t`A source's label is over ${SOURCE_LABEL_MAX} characters — cut short`,
      );
      label = label.slice(0, SOURCE_LABEL_MAX);
    }
    return label || url ? [[label, url]] : [];
  });
  if (sources.length > SOURCES_MAX)
    warnings.push(t`Only the first ${SOURCES_MAX} sources were kept`);
  return { sources: sources.slice(0, SOURCES_MAX), warnings };
}

export function parseByRole(
  raw: string,
  role: PlaceFieldRole,
): ParseResult<unknown> {
  switch (role) {
    case "latitude":
    case "longitude":
      return parseLatLng(raw);
    case "longestAbseil":
    case "hours":
    case "quality":
      return parseFloatStrict(raw, role);
    case "vGrade":
    case "aGrade":
    case "commitment":
    case "numAbseils":
      return parseIntStrict(raw, role);
    case "altNames":
      return parseAltNames(raw);
    case "sources":
      return parseSources(raw);
    default:
      // name, notes, attr:*, new-attr, discard — always string, no mismatch
      return { ok: true, value: raw };
  }
}
