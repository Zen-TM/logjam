import { useLayoutEffect, type RefObject } from "react";

// Positioning for everything the kit floats in the browser's top layer (menus,
// popovers, tooltips). The top layer is what escapes a panel's `overflow`, so a
// row menu is never clipped by the list it belongs to; the price is that the
// element no longer flows beside its trigger and has to be placed by hand.

export type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top-end"
  | "right-start"
  | "left-start";

type Box = { top: number; left: number; right: number; bottom: number };
type Size = { width: number; height: number };

/** Never closer than this to a viewport edge. */
const VIEWPORT_MARGIN = 8;

export type Side = "bottom" | "top" | "right" | "left";

/**
 * Where to put a floating box of `size` beside `anchor`. Flips to the opposite
 * side only when the preferred side runs off the viewport AND the other side
 * has room, then clamps into the viewport either way — a menu partly over its
 * trigger is usable, a menu off-screen is not.
 *
 * `keep` is the side a first placement chose: it holds that side however the
 * box has grown since (a panel that grows must never jump across its anchor),
 * and the caller is told which side was used. `capHeight` also returns how
 * tall the box may be on a vertical side, for the caller to scroll inside, and
 * lets a box that fits neither side take the roomier one.
 */
export function floatingPosition(
  anchor: Box,
  size: Size,
  viewport: Size,
  placement: Placement,
  gap = 8,
  { keep, capHeight = false }: { keep?: Side; capHeight?: boolean } = {},
): { top: number; left: number; side: Side; maxHeight: number | null } {
  const [preferred, align] = placement.split("-") as [Side, "start" | "end"];
  const roomBelow = viewport.height - VIEWPORT_MARGIN - anchor.bottom - gap;
  const roomAbove = anchor.top - gap - VIEWPORT_MARGIN;
  const roomRight = viewport.width - VIEWPORT_MARGIN - anchor.right - gap;
  const roomLeft = anchor.left - gap - VIEWPORT_MARGIN;
  const rooms: Record<Side, [number, number]> = {
    bottom: [roomBelow, size.height],
    top: [roomAbove, size.height],
    right: [roomRight, size.width],
    left: [roomLeft, size.width],
  };
  const opposite: Record<Side, Side> = {
    bottom: "top",
    top: "bottom",
    right: "left",
    left: "right",
  };
  const fits = (s: Side) => rooms[s][0] >= rooms[s][1];
  const other = opposite[preferred];
  let side: Side = keep ?? preferred;
  if (!keep && !fits(preferred)) {
    if (fits(other)) side = other;
    else if (capHeight && rooms[other][0] > rooms[preferred][0]) side = other;
  }

  const vertical = side === "bottom" || side === "top";
  // Never taller than the viewport: an anchor scrolled out of sight has
  // "room" past either edge, and the popover's own CSS cap must not be undone.
  const maxHeight =
    capHeight && vertical
      ? Math.max(
          0,
          Math.min(rooms[side][0], viewport.height - 2 * VIEWPORT_MARGIN),
        )
      : null;
  const height =
    maxHeight === null ? size.height : Math.min(size.height, maxHeight);

  let top: number;
  let left: number;
  if (vertical) {
    left = align === "start" ? anchor.left : anchor.right - size.width;
    top = side === "bottom" ? anchor.bottom + gap : anchor.top - gap - height;
  } else {
    top = anchor.top;
    left =
      side === "right" ? anchor.right + gap : anchor.left - gap - size.width;
  }

  const clamp = (value: number, extent: number, limit: number) =>
    Math.min(
      Math.max(value, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, limit - extent - VIEWPORT_MARGIN),
    );
  return {
    top: clamp(top, height, viewport.height),
    left: clamp(left, size.width, viewport.width),
    side,
    maxHeight,
  };
}

/** Keeps an open floating element pinned to its anchor through resizes,
 *  scrolls (of any ancestor) and changes to its own size. It keeps the side it
 *  first chose until it closes or its anchor moves, so growing never flips it
 *  across the anchor. `capHeight` limits its height to the room on that side
 *  (the element scrolls its own contents: `overflow: auto`).
 *  Guard: floating.test.tsx ("useAnchoredPosition"). */
export function useAnchoredPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  floatingRef: RefObject<HTMLElement | null>,
  placement: Placement,
  gap?: number,
  capHeight = false,
): void {
  useLayoutEffect(() => {
    if (!open) return;
    const floating = floatingRef.current;
    let side: Side | undefined;
    let anchorAt = "";
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor || !floating) return;
      const box = anchor.getBoundingClientRect();
      const at = `${box.top},${box.left},${box.width},${box.height},${window.innerWidth},${window.innerHeight}`;
      if (at !== anchorAt) {
        // The anchor moved or the window was resized: choose afresh, from the
        // size the contents want.
        anchorAt = at;
        side = undefined;
        floating.style.maxHeight = "";
      }
      const placed = floatingPosition(
        box,
        floating.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        placement,
        gap,
        { keep: side, capHeight },
      );
      side = placed.side;
      floating.style.top = `${placed.top}px`;
      floating.style.left = `${placed.left}px`;
      if (placed.maxHeight !== null)
        floating.style.maxHeight = `${placed.maxHeight}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    if (floating) observer.observe(floating);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      // A floating element that stops being placed (docked by CSS) must not
      // keep the last spot. Guard: Menu.test.tsx ("a docked Popover").
      if (floating) {
        floating.style.maxHeight = "";
        floating.style.top = "";
        floating.style.left = "";
      }
    };
  }, [open, anchorRef, floatingRef, placement, gap, capHeight]);
}
