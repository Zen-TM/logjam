// Builds the docs site (https://logjam.earth/docs/) into dist/docs/ from
// Markdown in the repo: the user guide in docs/guide/, and the developer docs
// where they already live, rendered rather than copied, so GitHub and the site
// show the same text. `npm run build` runs it after Vite; Pagefind indexes the
// result for search. Guard: src/docsSite.test.ts.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUG_REPORT_URL,
  SOURCE_URL,
  THEME_SCHEMES,
  t,
  webScaleProperties,
  webSchemeProperties,
} from "@logjam/shared";
import { Marked } from "marked";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

const inDir = (dir, pattern) =>
  readdirSync(join(REPO, dir))
    .filter((name) => pattern.test(name))
    .sort()
    .map((name) => `${dir}/${name}`);

const POLICIES_TITLE = t`Policies`;

/** The sidebar, in order. A page is listed here or it is not built. */
export const SECTIONS = [
  {
    title: t`User guide`,
    pages: [
      "docs/guide/index.md",
      "docs/guide/places.md",
      "docs/guide/trips.md",
      "docs/guide/plans.md",
      "docs/guide/sharing.md",
      "docs/guide/maps.md",
      "docs/guide/offline.md",
      "docs/guide/exports.md",
      "docs/guide/importing.md",
    ],
  },
  {
    title: POLICIES_TITLE,
    pages: ["docs/DATA-ACCESS-POLICY.md", "SECURITY.md", "CODE_OF_CONDUCT.md"],
  },
  {
    title: t`Developers`,
    pages: [
      "README.md",
      "CONTRIBUTING.md",
      "docs/dev-setup.md",
      "docs/architecture.md",
      "shared/DESIGN.md",
      "frontend/DESIGN.md",
      "mobile/DESIGN.md",
      "topo/README.md",
      "infra/terraform/README.md",
    ],
  },
  {
    title: t`Operations`,
    pages: [
      "docs/incident-response.md",
      // A one-off, not an operation anyone repeats.
      ...inDir("docs/operations", /\.md$/).filter(
        (path) => !path.endsWith("purge-legacy-topo-jobs.md"),
      ),
    ],
  },
  {
    title: t`Decisions`,
    pages: [
      "docs/decisions/README.md",
      ...inDir("docs/decisions", /^\d{4}-.+\.md$/).filter(
        (path) => !path.endsWith("0000-template.md"),
      ),
    ],
  },
];

/** A sidebar label where a page's own title would not say what it is. */
const LABELS = {
  "README.md": t`Overview`,
  "docs/DATA-ACCESS-POLICY.md": t`Who can access your data`,
};

/** First under Policies, served by Logjam Web outside the docs. */
const LEGAL_PAGES = [
  { title: t`Privacy`, href: "/privacy.html" },
  { title: t`Terms`, href: "/tos.html" },
];

const POLICY_SECTION = SECTIONS.find((s) => s.title === POLICIES_TITLE);

/** A page's file under docs/: the guide at the top, a policy under policies/,
 *  the rest under dev/. */
export function outputPath(source) {
  if (source.startsWith("docs/guide/"))
    return source.slice("docs/guide/".length).replace(/\.md$/, ".html");
  const slug = source
    .replace(/^docs\//, "")
    .replace(/\.md$/, "")
    .replaceAll("/", "-")
    .toLowerCase();
  const folder = POLICY_SECTION.pages.includes(source) ? "policies" : "dev";
  return `${folder}/${slug}.html`;
}

/** GitHub's heading anchors, so a link written for GitHub lands here too. */
function slugger() {
  const seen = new Map();
  return (text) => {
    const base = text
      .toLowerCase()
      .trim()
      .replace(/<[^>]*>/g, "")
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

const escapeHtml = (s) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/** Where a link in `source` goes: a built page, else the file on GitHub. */
function resolveHref(href, source, pages) {
  if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return href;
  const [path, hash] = href.split("#");
  const target = posix.normalize(posix.join(posix.dirname(source), path));
  if (target.startsWith(".."))
    throw new Error(`${source}: ${href} leaves the repo`);
  const anchor = hash ? `#${hash}` : "";
  if (pages.has(target)) return `/docs/${outputPath(target)}${anchor}`;
  if (!existsSync(join(REPO, target)))
    throw new Error(`${source}: ${href} points at nothing`);
  return `${SOURCE_URL}/blob/main/${target}${anchor}`;
}

function render(source, pages) {
  const slug = slugger();
  const toc = [];
  let title = "";
  let diagrams = false;
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === "link")
        token.href = resolveHref(token.href, source, pages);
    },
    renderer: {
      heading({ tokens, depth, text }) {
        const html = this.parser.parseInline(tokens);
        const id = slug(text);
        if (depth === 1 && !title) {
          title = text.replaceAll("`", "");
          return "";
        }
        if (depth === 2) toc.push({ id, html });
        return `<h${depth} id="${id}"><a class="anchor" data-pagefind-ignore href="#${id}" aria-hidden="true" tabindex="-1">#</a>${html}</h${depth}>\n`;
      },
      // Raw HTML in Markdown is shown as text: no rendered page needs it, and
      // a placeholder such as <name> would otherwise vanish as an unknown tag.
      html({ text }) {
        return escapeHtml(text);
      },
      code({ text, lang }) {
        if (lang === "mermaid") {
          diagrams = true;
          return `<pre class="mermaid" data-pagefind-ignore>${escapeHtml(text)}</pre>\n`;
        }
        return `<figure class="code"><pre><code>${escapeHtml(text)}</code></pre></figure>\n`;
      },
    },
  });
  const body = marked
    .parse(readFileSync(join(REPO, source), "utf8"))
    .replaceAll("<table>", '<div class="table"><table>')
    .replaceAll("</table>", "</table></div>");
  return { title: title || source, toc, body, diagrams };
}

const css = () => {
  const props = (pairs) => pairs.map(([k, v]) => `${k}:${v};`).join("");
  return `:root{${props(webScaleProperties())}${props(webSchemeProperties(THEME_SCHEMES.sandstone))}}
@media (prefers-color-scheme: light){:root{${props(webSchemeProperties(THEME_SCHEMES.ghostGum))}}}
${readFileSync(new URL("docs.css", import.meta.url), "utf8")}`;
};

function sidebar(current) {
  const group = ({ title, pages }) => {
    const open = pages.includes(current) || title === SECTIONS[0].title;
    const links = pages
      .map(
        (p) =>
          `<a href="/docs/${outputPath(p)}"${p === current ? ' aria-current="page"' : ""}>${escapeHtml(LABELS[p] ?? titles.get(p))}</a>`,
      )
      .join("");
    const legal =
      title === POLICIES_TITLE
        ? LEGAL_PAGES.map((p) => `<a href="${p.href}">${p.title}</a>`).join("")
        : "";
    return `<details${open ? " open" : ""}><summary>${title}</summary>${legal}${links}</details>`;
  };
  return SECTIONS.map(group).join("");
}

// Every page refuses inline script, so its own script is docs.js (copied in
// buildDocs) and the search strings ride in JSON, which a browser never runs.
// Search needs 'wasm-unsafe-eval'; Mermaid and Pagefind write inline styles.
// connect-src and img-src are the point: a script that does run here, where
// Logjam Web's sign-in tokens are, cannot send one anywhere else.
// Guard: src/docsSite.test.ts.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function page({ source, section, title, toc, body, diagrams, prev, next }) {
  const link = (p, label) =>
    p
      ? `<a class="${label === t`Next` ? "next" : "prev"}" href="/docs/${outputPath(p)}"><span>${label}</span>${escapeHtml(LABELS[p] ?? titles.get(p))}</a>`
      : "";
  const onThisPage = toc.length
    ? `<aside class="toc" aria-label="${t`On this page`}"><div class="label">${t`On this page`}</div>${toc.map((h) => `<a href="#${h.id}">${h.html}</a>`).join("")}</aside>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<title>${escapeHtml(title)} · ${t`Logjam docs`}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/docs/pagefind/pagefind-component-ui.css">
<script src="/docs/pagefind/pagefind-component-ui.js" type="module"></script>
<style>${css()}</style>
</head>
<body>
<header>
<a class="brand" href="/docs/index.html"><img src="/favicon.svg" alt="" width="28" height="27">Logjam <span>${t`Docs`}</span></a>
<pagefind-config bundle-path="/docs/pagefind/"></pagefind-config>
<pagefind-searchbox id="search" placeholder="${t`Search the docs`}" hide-shortcut></pagefind-searchbox>
<a class="button" href="/">${t`Open Logjam Web`}</a>
</header>
<div class="layout">
<details class="menu" open><summary>${t`Contents`}</summary><nav aria-label="${t`Docs`}">${sidebar(source)}</nav></details>
<main data-pagefind-body>
<div class="eyebrow">${section}</div>
<h1>${escapeHtml(title)}</h1>
${body}
<nav class="pager" aria-label="${t`Previous and next`}">${link(prev, t`Previous`)}${link(next, t`Next`)}</nav>
<a class="edit" href="${SOURCE_URL}/edit/main/${source}">${t`Edit this page on GitHub`}</a>
</main>
${onThisPage}
</div>
<footer>
<a href="/tos.html">${t`Terms`}</a><span aria-hidden="true">·</span>
<a href="/privacy.html">${t`Privacy`}</a><span aria-hidden="true">·</span>
<a href="${SOURCE_URL}">${t`Source`}</a><span aria-hidden="true">·</span>
<a href="${BUG_REPORT_URL}">${t`Report a bug`}</a>
</footer>
<script type="application/json" id="search-strings">${JSON.stringify({
    zero_results: t`Nothing matches [SEARCH_TERM]`,
    one_result: t`[COUNT] result for [SEARCH_TERM]`,
    many_results: t`[COUNT] results for [SEARCH_TERM]`,
  }).replaceAll("<", "\\u003c")}</script>
${diagrams ? `<script src="/docs/mermaid.min.js"></script>` : ""}
<script src="/docs/docs.js" type="module"></script>
</body>
</html>
`;
}

const titles = new Map();

/** Writes every page under `out`; returns the files written, relative to it. */
export function buildDocs(out) {
  const pages = new Set(SECTIONS.flatMap((s) => s.pages));
  const rendered = new Map();
  for (const source of pages) {
    const r = render(source, pages);
    rendered.set(source, r);
    titles.set(source, r.title);
  }
  mkdirSync(out, { recursive: true });
  copyFileSync(
    createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js"),
    join(out, "mermaid.min.js"),
  );
  copyFileSync(new URL("docs.js", import.meta.url), join(out, "docs.js"));
  const written = [];
  for (const { title: section, pages: list } of SECTIONS) {
    list.forEach((source, i) => {
      const file = outputPath(source);
      const html = page({
        source,
        section,
        ...rendered.get(source),
        prev: list[i - 1],
        next: list[i + 1],
      });
      mkdirSync(dirname(join(out, file)), { recursive: true });
      writeFileSync(join(out, file), html);
      written.push(file);
    });
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = fileURLToPath(new URL("../dist/docs/", import.meta.url));
  console.log(`docs: ${buildDocs(out).length} pages in ${out}`);
}
