// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ts from "typescript";
import {
  copySay,
  copyViolations,
  DOCS_URL,
  ratchetReads,
  scanSources,
} from "@logjam/shared";
import {
  buildDocs,
  CSP,
  outputPath,
  SECTIONS,
} from "../scripts/build-docs.mjs";

// The docs site (scripts/build-docs.mjs). Built once into a temporary folder.
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const GUIDE = "docs/guide";
let out = "";
let written: string[] = [];

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), "logjam-docs-"));
  written = buildDocs(out);
}, 30_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

/** Every message Logjam Web, Logjam GPS and shared can show, `{0}` for a value. */
function screenText(): string[] {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (!ratchetReads(entry.name, entry.isDirectory())) return [];
      return entry.isDirectory() ? files(path) : [path];
    });
  return ["shared", "frontend", "mobile"].flatMap((name) =>
    scanSources(
      ts,
      name,
      files(join(REPO, name, "src")).map((path) => ({
        path,
        source: readFileSync(path, "utf8"),
      })),
    ).messages.map((message) => message.key),
  );
}

/** Bold in the guide that no message holds. */
const NOT_MESSAGES = new Set([
  // Place types and fields a new account starts with: data, not text in code.
  ...["Canyon", "Campsite", "V grade", "Longest pitch"],
  // On the ELVIS website.
  ...["Search", "Industry", "Recreation"],
  // File formats.
  ...["GeoTIFF", "GeoPackage", "MBTiles"],
]);

describe("the docs site", () => {
  // Mutation: drop a page from SECTIONS, or add a .md to docs/guide/ without listing it.
  it("builds every guide page, and only listed pages", () => {
    const listed = SECTIONS.flatMap((s) => s.pages);
    const guide = readdirSync(join(REPO, GUIDE))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `${GUIDE}/${name}`);
    expect(guide.length).toBeGreaterThan(5);
    expect(guide.filter((page) => !listed.includes(page))).toEqual([]);
    expect(written.sort()).toEqual(listed.map(outputPath).sort());
  });

  // Mutation: stop rewriting relative links in resolveHref, or rename a heading a link points at.
  it("sends every link between pages to a page and heading that exist", () => {
    const ids = new Map(
      written.map((file) => [
        `/docs/${file}`,
        new Set(
          [
            ...readFileSync(join(out, file), "utf8").matchAll(/ id="([^"]+)"/g),
          ].map((m) => m[1]),
        ),
      ]),
    );
    const broken: string[] = [];
    let bodyLinks = 0;
    for (const file of written) {
      const html = readFileSync(join(out, file), "utf8");
      // The floor counts links written in Markdown, not the sidebar, pager or
      // heading anchors every page carries.
      bodyLinks += (
        html
          .slice(
            html.indexOf("data-pagefind-body"),
            html.indexOf('class="pager"'),
          )
          .replace(/<a class="anchor"[^>]*>/g, "")
          .match(/href="(\/docs\/|#)/g) ?? []
      ).length;
      for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
        // Another site, or a file Logjam Web serves beside the docs.
        if (/^[a-z]+:/.test(href)) continue;
        if (href.startsWith("/") && !href.startsWith("/docs/")) continue;
        if (/^\/docs\/(pagefind|mermaid)/.test(href)) continue;
        if (!href.startsWith("/docs/") && !href.startsWith("#")) {
          broken.push(`${file}: ${href} (not rewritten)`);
          continue;
        }
        const [path, hash] = href.split("#");
        const page = path || `/docs/${file}`;
        if (!ids.has(page)) broken.push(`${file}: ${href}`);
        else if (hash && !ids.get(page)?.has(decodeURIComponent(hash)))
          broken.push(`${file}: ${href} (no such heading)`);
      }
    }
    expect(bodyLinks).toBeGreaterThan(300);
    expect(broken).toEqual([]);
  });

  // Mutation: write "the app" or "basemap" in a guide page.
  it("holds the user guide to the copy rules", () => {
    const hits: string[] = [];
    let lines = 0;
    for (const name of readdirSync(join(REPO, GUIDE))) {
      if (!name.endsWith(".md")) continue;
      readFileSync(join(REPO, GUIDE, name), "utf8")
        .split("\n")
        .forEach((line, i) => {
          // What a reader sees: no code, no link targets, no Markdown marks.
          const text = line
            .replace(/`[^`]*`/g, "x")
            // A map's own name, as Logjam Web and Logjam GPS label it.
            .replace(/NSW Base Map/g, "x")
            .replace(/\]\([^)]*\)/g, "]")
            .replace(/^\s*(?:#+|[-*]|\d+\.|>)\s*/, "")
            .replace(/[*_[\]]/g, "");
          if (!text.trim()) return;
          lines += 1;
          for (const id of copyViolations(text))
            hits.push(
              `${GUIDE}/${name}:${i + 1} ${copySay(id)} — ${line.trim()}`,
            );
        });
    }
    expect(lines).toBeGreaterThan(100);
    expect(hits).toEqual([]);
  });

  // Mutation: rename a button the guide names (t`Sync now`) in its component.
  it("names only buttons and labels that are still on the screen", () => {
    const shown = screenText();
    expect(shown.length).toBeGreaterThan(3000);
    const exact = new Set(shown);
    const holed = shown
      .filter((text) => /\{\d+\}/.test(text) && /[A-Za-z]{4}/.test(text))
      .map(
        (text) =>
          new RegExp(
            `^${text
              .split(/\{\d+\}/)
              .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
              .join(".+")}$`,
          ),
      );
    const onScreen = (name: string) =>
      exact.has(name) ||
      holed.some((pattern) => pattern.test(name)) ||
      // Part of a longer message; one word would match almost anything.
      (name.includes(" ") && shown.some((text) => text.includes(name)));
    let names = 0;
    const gone: string[] = [];
    for (const file of readdirSync(join(REPO, GUIDE))) {
      if (!file.endsWith(".md")) continue;
      const text = readFileSync(join(REPO, GUIDE, file), "utf8").replace(
        /`[^`\n]*`/g,
        "",
      );
      for (const [, bold] of text.matchAll(/\*\*([^*]+)\*\*/g)) {
        names += 1;
        // An icon, which no message holds.
        if (/^[^A-Za-z0-9]+$/.test(bold) || NOT_MESSAGES.has(bold)) continue;
        if (!onScreen(bold.replace(/:$/, ""))) gone.push(`${file}: ${bold}`);
      }
    }
    expect(names).toBeGreaterThan(300);
    expect(
      gone,
      "Bold in docs/guide/ is text on the screen. Update the guide to what " +
        "the screen now says, or take the bold off if it is not a label.",
    ).toEqual([]);
  }, 60_000);

  // Mutation: change DOCS_URL, or rename docs/guide/index.md.
  it("is where Logjam Web and Logjam GPS link as Help", () => {
    const { origin, pathname } = new URL(DOCS_URL);
    expect(origin).toBe("https://logjam.earth");
    expect(pathname).toBe(`/docs/${outputPath(`${GUIDE}/index.md`)}`);
    expect(written).toContain(outputPath(`${GUIDE}/index.md`));
  });

  // Mutation: drop the CSP meta from page(), put a script back inline, or
  // widen connect-src.
  it("holds every page to a CSP that refuses inline script and other hosts", () => {
    expect(CSP).toContain("connect-src 'self';");
    expect(CSP).toContain("img-src 'self' data:;");
    expect(CSP).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(written.length).toBeGreaterThan(50);
    const bad: string[] = [];
    for (const file of written) {
      const html = readFileSync(join(out, file), "utf8");
      if (
        !html.includes(
          `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
        )
      )
        bad.push(`${file}: no CSP`);
      for (const [tag] of html.matchAll(/<script\b[^>]*>/g))
        if (!/ src="|type="application\/json"/.test(tag))
          bad.push(`${file}: ${tag}`);
    }
    expect(bad).toEqual([]);
  });
});
