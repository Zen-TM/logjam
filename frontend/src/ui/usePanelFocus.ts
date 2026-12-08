import { useEffect, type RefObject } from "react";
import { useEscape } from "./useEscape";

// The way in and out of a page inside a panel (frontend/DESIGN.md): focus goes
// to the back arrow on the way in and to the row that was opened on the way
// out, and Escape is the back arrow. A page that draws a `Hero` with `onBack`
// has an arrow, so this reads the DOM and every such page joins with no wiring,
// whether it is a panel of its own (a place) or a step inside one (a Settings
// page, the leaderboard).

const ROW_OPEN = "[data-row-open]";
const ARROW = "header[data-back] > button";
const PAGE_ARROW = "header[data-back='page'] > button";

// How long after a page swap a lost focus is put back.
const ARRIVAL_MS = 1500;

type Remembered = { index: number; text: string };

/** Where the panel is: a root page (no arrow), a destination root whose arrow
 *  the panel draws (`data-back="panel"`: More's), or a page with its own arrow,
 *  which sits one layer deeper when the panel already has an arrow of its own
 *  (the root has `data-root-back`). */
type Layer = { kind: "root" | "panel" | "page"; depth: number };

const layerOf = (root: Element): Layer => {
  if (root.querySelector(PAGE_ARROW))
    return { kind: "page", depth: root.hasAttribute("data-root-back") ? 2 : 1 };
  if (root.querySelector(ARROW)) return { kind: "panel", depth: 1 };
  return { kind: "root", depth: 0 };
};

const lost = () =>
  document.activeElement == null || document.activeElement === document.body;

/** The row that held focus last, found again: the same title if it is still
 *  listed, else the one now in its place (the next row after a delete). */
function rowAfter(root: Element, { index, text }: Remembered) {
  const opens = Array.from(root.querySelectorAll<HTMLElement>(ROW_OPEN));
  return (
    (opens[index]?.textContent === text ? opens[index] : undefined) ??
    opens.find((open) => open.textContent === text) ??
    opens[Math.min(index, opens.length - 1)]
  );
}

export function usePanelFocus(rootRef: RefObject<HTMLElement | null>) {
  useEscape(rootRef, () => {
    const root = rootRef.current;
    const back = root?.querySelector<HTMLElement>(ARROW);
    // Escape in a field is the field's own; on a page with no arrow there is
    // no layer to undo.
    if (!back || document.activeElement?.closest("input, textarea, select"))
      return false;
    back.click();
  });

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // The row last focused on a page with no arrow of its own, by layer: the
    // root (0) and a destination root (1), which the way back returns to.
    const remembered: (Remembered | null)[] = [null, null];
    let layer = layerOf(root);
    let before = layer; // where the last swap came from

    const onFocusIn = (event: FocusEvent) => {
      const open = (event.target as Element)
        .closest("[data-row]")
        ?.querySelector<HTMLElement>(ROW_OPEN);
      if (!open) return;
      const opens = Array.from(root.querySelectorAll(ROW_OPEN));
      const now = layerOf(root);
      if (now.kind === "page") return;
      remembered[now.depth] = {
        index: opens.indexOf(open),
        text: open.textContent ?? "",
      };
    };

    // Only a page that swapped, and only when the swap took focus with it (the
    // row or the arrow that held it is gone): a click on the rail or the map
    // keeps its own.
    const place = (next: Layer, from: Layer) => {
      // Back out to a root or a destination root: the row that was opened. A
      // way in, or a destination root reached from More: the arrow.
      const row =
        next.kind === "root" || (next.kind === "panel" && from.depth > 1)
          ? remembered[next.depth]
          : null;
      const target = row
        ? rowAfter(root, row)
        : root.querySelector<HTMLElement>(ARROW);
      target?.focus();
      return target != null;
    };
    let arriving = 0; // until when a lost focus is put back (ms)
    const observer = new MutationObserver(() => {
      const next = layerOf(root);
      if (next.kind !== layer.kind || next.depth !== layer.depth) {
        before = layer;
        layer = next;
        arriving = performance.now() + ARRIVAL_MS;
        // A confirm that caused the swap (Delete) is still closing: wait it out.
        const settle = (frames: number) =>
          requestAnimationFrame(() => {
            if (!lost()) {
              if (frames > 0 && document.querySelector("dialog[open]"))
                settle(frames - 1);
              return;
            }
            if (place(next, before)) return;
            if (frames > 0) settle(frames - 1);
            else {
              // No row to go back to (the list is empty): its title.
              const title = root.querySelector<HTMLElement>("header h2");
              if (title) {
                title.tabIndex = -1;
                title.focus();
              }
            }
          });
        settle(60);
      } else if (performance.now() < arriving) {
        // The list is still arriving: a delete refetches it, and the row that
        // took focus may be the one that goes.
        requestAnimationFrame(() => lost() && place(next, before));
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    root.addEventListener("focusin", onFocusIn);
    return () => {
      observer.disconnect();
      root.removeEventListener("focusin", onFocusIn);
    };
  }, [rootRef]);
}
