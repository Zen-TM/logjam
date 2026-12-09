import { expect, type Page } from "@playwright/test";

/** The page nav (the tab bar on a phone, the rail on a desk) during a map flow:
 *  inert, painted dimmed, and painted ABOVE the map, so the dimming can be seen.
 *  A dimmed bar that sits under the map is invisible, which is what an opacity
 *  wrapper around it did. */
export async function expectNavDimmed(page: Page) {
  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav).toHaveAttribute("inert", "");
  const seen = await nav.evaluate((el) => {
    // Opacity compounds down the tree: a dimmed ancestor dims the bar too.
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement)
      opacity *= Number(getComputedStyle(n).opacity);
    // `inert` hides the bar from hit testing, so lift it for one lookup: the
    // question is what is painted at its centre.
    el.removeAttribute("inert");
    (el as HTMLElement).style.pointerEvents = "auto";
    const box = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    el.setAttribute("inert", "");
    (el as HTMLElement).style.pointerEvents = "";
    return { opacity, onTop: top !== null && el.contains(top) };
  });
  expect(seen.opacity).toBeLessThan(1);
  expect(seen.onTop).toBe(true);
}
