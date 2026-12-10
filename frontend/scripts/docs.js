// Every docs page's own script, kept out of the HTML so the pages' CSP can
// refuse inline script (build-docs.mjs, guard: src/docsSite.test.ts). Loaded
// as a module, after Pagefind's.

if (matchMedia("(max-width: 900px)").matches) {
  document.querySelector(".menu").open = false;
}

window.PagefindComponents?.getInstanceManager()
  .getInstance("default")
  .setTranslations(
    JSON.parse(document.getElementById("search-strings").textContent),
  );

// Mermaid draws in the page's own colours, read from its tokens.
if (window.mermaid) {
  const v = (name) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  window.mermaid.initialize({
    startOnLoad: true,
    theme: "base",
    themeVariables: {
      fontFamily: "system-ui, sans-serif",
      primaryColor: v("--color-card"),
      primaryTextColor: v("--color-text"),
      primaryBorderColor: v("--color-line-strong"),
      lineColor: v("--color-text-muted"),
      clusterBkg: v("--color-field"),
      clusterBorder: v("--color-line"),
      edgeLabelBackground: v("--color-page"),
      textColor: v("--color-text"),
    },
  });
}
