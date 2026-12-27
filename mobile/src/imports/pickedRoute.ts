// Where a file picked in Logjam GPS goes, told by its first bytes. Content URIs
// and renamed downloads make the name a poor witness, so it only decides what
// the bytes can't: a CSV, which has no magic.
import { classifyIncomingBytes, type IncomingFileKind } from "./incomingIntent";

export type PickedRoute =
  | { to: "geoPdf" }
  | { to: "vector"; name: string }
  | { to: "csv" }
  | { to: "unknown" };

/** The names the vector parser can dispatch on, for each sniffed kind. */
const EXTENSIONS: Record<Exclude<IncomingFileKind, "pdf">, RegExp> = {
  gpx: /\.gpx$/i,
  kml: /\.kml$/i,
  kmz: /\.kmz$/i,
  geojson: /\.(geojson|json)$/i,
};

export function routePickedFile(name: string, head: Uint8Array): PickedRoute {
  const kind = classifyIncomingBytes(head);
  if (kind === "pdf") return { to: "geoPdf" };
  if (kind !== null) {
    return {
      to: "vector",
      name: EXTENSIONS[kind].test(name) ? name : `${name}.${kind}`,
    };
  }
  // Unrecognised bytes: a PDF with junk before its header, or a GPX behind a
  // long comment, still has its name.
  if (/\.pdf$/i.test(name)) return { to: "geoPdf" };
  if (/\.csv$/i.test(name)) return { to: "csv" };
  return Object.values(EXTENSIONS).some((extension) => extension.test(name))
    ? { to: "vector", name }
    : { to: "unknown" };
}
