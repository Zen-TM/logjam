// One finger scrolls a PDF and flings it, two zoom about the point between
// them, and a double tap zooms in and back out. `apply` is the only write of
// the view, so it never leaves the pages (`clampView`).
import {
  Animated,
  PanResponder,
  type GestureResponderEvent,
} from "react-native";
import {
  clampView,
  contentHeight,
  stepPage,
  zoomAt,
  type PageBox,
  type PdfView,
  type Stage,
} from "./pdfLayout";

const TAP_PX = 8;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 40;
const DOUBLE_TAP_ZOOM = 3;

export function createPdfGestures() {
  const x = new Animated.Value(0);
  const y = new Animated.Value(0);
  const scale = new Animated.Value(1);
  let view: PdfView = { x: 0, y: 0, scale: 1 };
  let stage: Stage & { top: number } = { width: 0, height: 0, top: 0 };
  let boxes: readonly PageBox[] = [];
  let onMove: (view: PdfView) => void = () => {};
  let onSettle: (view: PdfView) => void = () => {};

  const apply = (next: PdfView) => {
    view = clampView(next, stage, contentHeight(boxes));
    x.setValue(view.x);
    y.setValue(view.y);
    scale.setValue(view.scale);
    onMove(view);
  };

  /** The fingers' middle on the stage, and how far apart two are. */
  const read = (event: GestureResponderEvent) => {
    const [a, b = a] = event.nativeEvent.touches;
    return {
      count: Math.min(2, event.nativeEvent.touches.length),
      x: (a.pageX + b.pageX) / 2,
      y: (a.pageY + b.pageY) / 2 - stage.top,
      apart: Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)),
    };
  };

  const fling = new Animated.ValueXY({ x: 0, y: 0 });
  let flungFrom = view;
  fling.addListener((moved) =>
    apply({ ...view, x: flungFrom.x + moved.x, y: flungFrom.y + moved.y }),
  );

  // What the drag is measured from: taken again whenever a finger joins or
  // leaves, so the page never jumps.
  let start: { view: PdfView; at: ReturnType<typeof read> } | null = null;
  let pinched = false;
  let lastTap: { time: number; x: number; y: number } | null = null;

  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // React Native's Modal asks for every touch, so without this it takes the
    // gesture as the second finger lands, and a pinch does nothing.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (event) => {
      fling.stopAnimation();
      pinched = false;
      start = { view, at: read(event) };
    },
    onPanResponderMove: (event) => {
      if (event.nativeEvent.touches.length === 0) return;
      const at = read(event);
      if (at.count === 2) pinched = true;
      if (!start || start.at.count !== at.count) {
        start = { view, at };
        return;
      }
      const zoomed =
        at.count === 2
          ? zoomAt(
              start.view,
              (start.view.scale * at.apart) / start.at.apart,
              start.at,
            )
          : start.view;
      apply({
        ...zoomed,
        x: zoomed.x + at.x - start.at.x,
        y: zoomed.y + at.y - start.at.y,
      });
    },
    onPanResponderRelease: (event, gesture) => {
      if (pinched) return onSettle(view);
      if (Math.hypot(gesture.dx, gesture.dy) < TAP_PX) {
        const tap = {
          time: event.nativeEvent.timestamp,
          x: event.nativeEvent.pageX,
          y: event.nativeEvent.pageY - stage.top,
        };
        const second =
          lastTap &&
          tap.time - lastTap.time < DOUBLE_TAP_MS &&
          Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_TAP_PX;
        lastTap = second ? null : tap;
        if (second)
          apply(zoomAt(view, view.scale > 1.1 ? 1 : DOUBLE_TAP_ZOOM, tap));
        return onSettle(view);
      }
      flungFrom = view;
      fling.setValue({ x: 0, y: 0 });
      Animated.decay(fling, {
        velocity: { x: gesture.vx, y: gesture.vy },
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) onSettle(view);
      });
    },
    onPanResponderTerminate: () => onSettle(view),
  });

  return {
    x,
    y,
    scale,
    handlers: pan.panHandlers,
    listen(move: typeof onMove, settle: typeof onSettle) {
      onMove = move;
      onSettle = settle;
    },
    /** The stage was laid out, or the pages were. */
    setBounds(nextStage: typeof stage, nextBoxes: readonly PageBox[]) {
      stage = nextStage;
      boxes = nextBoxes;
      apply(view);
      onSettle(view);
    },
    /** To the next page or the one before, at the zoom it is. */
    step(by: 1 | -1) {
      fling.stopAnimation();
      apply(stepPage(boxes, view, stage, by));
      onSettle(view);
    },
    stop() {
      fling.stopAnimation();
      onMove = onSettle = () => {};
    },
  };
}
