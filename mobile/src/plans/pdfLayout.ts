// Where a PDF's pages sit in the viewer, and which part of them to draw. Pages
// stack in one column at the stage's width ("content" units, dp at zoom 1); a
// view is that column scaled, then moved by x and y.
export type Stage = { width: number; height: number };
export type PageSize = { widthPt: number; heightPt: number };
export type PageBox = PageSize & { top: number; height: number };
export type PdfView = { x: number; y: number; scale: number };
type Point = { x: number; y: number };

export const PAGE_GAP = 8;
export const MAX_ZOOM = 10;
/** One page's picture, at most: about 32 MB once decoded. */
const MAX_PAGE_PIXELS = 8_000_000;

export function layoutPages(
  pages: readonly PageSize[],
  width: number,
): PageBox[] {
  let top = 0;
  return pages.map((page) => {
    const height = (width * page.heightPt) / page.widthPt;
    const box = { ...page, top, height };
    top += height + PAGE_GAP;
    return box;
  });
}

export function contentHeight(boxes: readonly PageBox[]): number {
  const last = boxes.at(-1);
  return last ? last.top + last.height : 0;
}

/** The nearest view that shows no ground past the pages' edges; pages shorter
 *  than the stage sit in its middle. */
export function clampView(
  view: PdfView,
  stage: Stage,
  height: number,
): PdfView {
  const scale = Math.min(MAX_ZOOM, Math.max(1, view.scale));
  const spare = stage.height - height * scale;
  // `|| 0`: never a negative zero.
  return {
    scale,
    x: Math.min(0, Math.max(stage.width * (1 - scale), view.x)) || 0,
    y: spare >= 0 ? spare / 2 : Math.min(0, Math.max(spare, view.y)) || 0,
  };
}

/** `view` at another zoom, with what is under `at` staying there. */
export function zoomAt(view: PdfView, scale: number, at: Point): PdfView {
  const to = Math.min(MAX_ZOOM, Math.max(1, scale));
  const by = to / view.scale;
  return {
    scale: to,
    x: at.x - (at.x - view.x) * by,
    y: at.y - (at.y - view.y) * by,
  };
}

/** The first and last page on the stage. */
export function pagesInView(
  boxes: readonly PageBox[],
  view: PdfView,
  stage: Stage,
): { first: number; last: number } {
  const from = -view.y / view.scale;
  const to = from + stage.height / view.scale;
  const first = boxes.findIndex((box) => box.top + box.height > from);
  const last = boxes.findLastIndex((box) => box.top < to);
  return { first: Math.max(0, first), last: Math.max(0, last) };
}

/** The page the counter names: the one across the stage's middle, or the first
 *  or last at either end, where a short page never reaches the middle. */
export function currentPage(
  boxes: readonly PageBox[],
  view: PdfView,
  stage: Stage,
): number {
  if (view.y >= 0) return 0;
  const bottom = stage.height - contentHeight(boxes) * view.scale;
  if (view.y <= bottom + 0.5) return boxes.length - 1;
  const middle = (stage.height / 2 - view.y) / view.scale;
  return Math.max(
    0,
    boxes.findLastIndex((box) => box.top <= middle),
  );
}

/** The view a page button goes to, `by` pages on: the page's middle at the
 *  stage's, or its top at the top when it is taller. It passes over a page that
 *  would move nothing (all of a stage of short pages), and stays put when no
 *  page is left. */
export function stepPage(
  boxes: readonly PageBox[],
  view: PdfView,
  stage: Stage,
  by: 1 | -1,
): PdfView {
  const { scale, x } = view;
  for (
    let page = currentPage(boxes, view, stage) + by;
    boxes[page];
    page += by
  ) {
    const spare = stage.height - boxes[page].height * scale;
    const y = Math.max(0, spare / 2) - boxes[page].top * scale;
    const next = clampView({ x, y, scale }, stage, contentHeight(boxes));
    if (Math.abs(next.y - view.y) > 1) return next;
  }
  return view;
}

/** Part of one page to draw: where it goes in content units, what of the page
 *  it is (PDF points, origin at the bottom left), and its size in pixels. */
export type PdfPart = {
  page: number;
  left: number;
  top: number;
  width: number;
  height: number;
  rect: { x0: number; y0: number; x1: number; y1: number };
  pxWidth: number;
  pxHeight: number;
};

const px = (length: number) => Math.max(1, Math.round(length));

/** A whole page at the stage's width, fewer pixels for a very long one. */
export function wholePage(
  box: PageBox,
  page: number,
  width: number,
  pixelRatio: number,
): PdfPart {
  const pixels = width * box.height * pixelRatio * pixelRatio;
  const density = pixelRatio * Math.min(1, Math.sqrt(MAX_PAGE_PIXELS / pixels));
  return {
    page,
    left: 0,
    top: box.top,
    width,
    height: box.height,
    rect: { x0: 0, y0: 0, x1: box.widthPt, y1: box.heightPt },
    pxWidth: px(width * density),
    pxHeight: px(box.height * density),
  };
}

/** What is on the stage at its full sharpness, one part per page showing;
 *  nothing where the whole pages already are as sharp. */
export function sharpParts(
  boxes: readonly PageBox[],
  view: PdfView,
  stage: Stage,
  pixelRatio: number,
): PdfPart[] {
  const { first, last } = pagesInView(boxes, view, stage);
  const left = -view.x / view.scale;
  const width = stage.width / view.scale;
  const from = -view.y / view.scale;
  const to = from + stage.height / view.scale;
  const density = view.scale * pixelRatio;
  return boxes.slice(first, last + 1).flatMap((box, at) => {
    const page = first + at;
    const top = Math.max(from, box.top);
    const height = Math.min(to, box.top + box.height) - top;
    const whole = wholePage(box, page, stage.width, pixelRatio);
    if (height <= 0 || whole.pxWidth >= stage.width * density * 0.95) return [];
    const pt = box.widthPt / stage.width;
    return [
      {
        page,
        left,
        top,
        width,
        height,
        rect: {
          x0: left * pt,
          x1: (left + width) * pt,
          y1: box.heightPt - (top - box.top) * pt,
          y0: box.heightPt - (top + height - box.top) * pt,
        },
        pxWidth: px(width * density),
        pxHeight: px(height * density),
      },
    ];
  });
}
