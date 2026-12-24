import {
  createContext,
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Dimensions,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
  type HostInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ConfirmCopy } from "@logjam/shared";

import {
  opacity,
  radius,
  scrim,
  spacing,
  makeStyles,
  useTheme,
} from "../theme";
import { confirm } from "./confirm";
import { IconButton } from "./IconButton";
import { ToastHost } from "./Toast";
import { useKeyboardHeight } from "./useKeyboardHeight";
import { useReducedMotionRef } from "./useReducedMotion";
import {
  DISMISS_DISTANCE,
  sheetHolds,
  sheetPinAfterQuiet,
  sheetPinAfterTouch,
  sheetPins,
  sheetPulled,
  sheetRelease,
  sheetReseats,
  sheetSeated,
  sheetSize,
  sheetUnwinds,
} from "./sheetPull";
import { t } from "@logjam/shared";

// Slide-up modal sheet with a handle + title, capped at 80% height and
// scrolling within.
//
// Motion: the backdrop FADES while the sheet SLIDES (RN's
// `animationType="slide"` animates the whole modal, dragging the scrim up from
// the bottom with it, which reads as one moving slab instead of a dimmed
// screen). Hence `animationType="none"` plus two driven values.
//
// The whole sheet drags, not only its handle: pull it down past ~120pt (or
// flick it) to dismiss, otherwise it springs back. Content that scrolls drags
// the sheet once it is at its top, in the same gesture.
//
// That hand-off cannot be done from JS. A native ScrollView claims a vertical
// drag synchronously, at its touch slop, before a PanResponder has been asked;
// it does so even at its top with nowhere to scroll, and the JS touch is
// cancelled. So the sheet itself is the content of an OUTER ScrollView, below
// a spacer that fills what the sheet leaves of two screens, resting scrolled to
// the end: dragging the sheet down IS scrolling the outer view up. The inner
// ScrollView hands whatever it
// cannot scroll to the outer one (Android nested scrolling,
// `nestedScrollEnabled`), which is what makes one gesture cross from scrolling
// to dragging without a jump. Guard: `sheetPull.test.ts`.
//
// The hand-off is one way. When a drag that pulled the sheet down turns back
// up, Android scrolls the CONTENT: a ScrollView offers its parent only what it
// cannot scroll itself, and it can always scroll up. Left alone, the sheet
// stays down while its content slides, and closes on release. So the sheet is
// LIFTED by what the content has scrolled, up to the whole pull (`lift`
// below), on the native driver so it keeps to the finger. The inner
// ScrollView is pushed back down by the same amount, which leaves it where it
// was on screen: a scroll view that moves under the finger it is tracking
// reads its own movement as more drag. Its content has scrolled up by exactly
// the lift, so the content rides with the sheet and nothing appears to scroll
// until the sheet is back at its open position. Once the finger is off, the
// lift is folded into the two real scroll offsets (`settle`).
//
// Anchored. The dock's content is a constant two screens tall, the sheet at
// its bottom edge and the spacer taking the rest. A sheet that changes height
// (a tab with more rows, the keyboard) then grows UP, in the layout pass that
// draws its new content. With the content as tall as spacer plus sheet, the
// scroll's end moved with the sheet, the sheet grew DOWN from where it was,
// and it was a frame or more before the jump to the new end pulled it up.
// Guard: `sheetPull.test.ts`.
//
// ponytail: Android only. iOS does not chain two vertical scroll views inside
// one gesture, so there a scrollable sheet drags by its header; it needs a
// pan recogniser of its own if Logjam GPS ships on iOS.
//
// Coverage: `statusBarTranslucent` + `navigationBarTranslucent` put the scrim
// behind BOTH system bars, and the sheet carries the bottom inset in its own
// padding — so its surface runs to the physical bottom edge instead of
// stopping on the tab bar's colour.
//
// The modal covers the whole SCREEN, bars included, so that is the height the
// sheet slides in from. Window height is shorter by the bars where the system keeps
// them out of the window, so using it would delay the correction to the middle
// of the slide in.
const SHEET_TRAVEL = Dimensions.get("screen").height;
// How long the sheet must lie still, untouched, before it springs back or
// closes. A fling keeps reporting scroll, so it is never cut short.
const SETTLE_MS = 80;
/**
 * Lets a child freeze the sheet's scroll for the rest of a touch.
 *
 * A gesture has ONE owner. The scroll and a child that reads a drag (the
 * profile charts) are competing for the same finger, and the native ScrollView
 * will happily intercept a drag mid-way through if it wanders vertically past
 * its touch slop — so a scrub that curves gets stolen and the reading jumps
 * away under the finger. A child that has decided the gesture is ITS gesture
 * locks the scroll until the finger lifts.
 *
 * The context is optional: a chart rendered outside a sheet reads null here and
 * simply has nothing to lock.
 */
export const SheetScrollLock = createContext<{
  setLocked: (locked: boolean) => void;
} | null>(null);

/**
 * How a `FieldError` that has just appeared asks the sheet to bring it into
 * view (shared/DESIGN.md §11, "Form errors"). Null outside a sheet.
 */
export const SheetErrorReveal = createContext<
  ((target: HostInstance) => void) | null
>(null);

/**
 * The sheet as it was last drawn open. An owner empties its sheet in the
 * render that closes it (no title, no rows) and the keyboard starts down, so
 * a sheet drawing what it was handed would slide out as an empty shell of
 * another height. A sheet that shrinks also shortens the scroll it is dragged
 * by: the offset the drag left is then past the new end, Android clamps it, and
 * the shell jumps back up in the middle of the slide out.
 */
const Held = memo(
  function Held({ children }: { visible: boolean; children: React.ReactNode }) {
    return children;
  },
  (_last, next) => sheetHolds(next),
);

export function BottomSheet({
  visible,
  onClose,
  onClosed,
  title,
  onBack,
  footer,
  overlay,
  header,
  children,
  closable = true,
  discard = null,
  onTopChange,
  steady = false,
  scrollKey,
}: {
  visible: boolean;
  onClose: () => void;
  /**
   * Non-null while the form holds work (shared/DESIGN.md §10): every way out
   * (×, the back gesture, the backdrop, a drag, `onBack`) raises this confirm
   * first, and `onClose` runs only on its verb. A drag springs back while it
   * is up. Leave it null in a sub-mode, which backs out to the form without
   * asking. Guard: `formDiscard.test.ts`.
   */
  discard?: ConfirmCopy | null;
  /**
   * False while the sheet's work can't be left (a save in flight, whose
   * reply would land on whatever opens next): a drag springs back, and the
   * back gesture, the backdrop and × do nothing.
   */
  closable?: boolean;
  title: string;
  /**
   * Renders a back arrow beside the title. Present only for a sheet showing a
   * SUB-MODE — it returns to the parent mode, and is not a way to close.
   */
  onBack?: () => void;
  /**
   * Fired once the sheet has finished closing AND unmounted. Use it to run
   * anything that must not overlap the modal window — a permission request or a
   * system picker launched while a Modal is up can never attach its own window,
   * and its promise simply never settles.
   */
  onClosed?: () => void;
  /**
   * Pinned below the scroll area — put the sheet's primary action here whenever
   * its content can outgrow the 80% cap. A confirm button that scrolls away
   * with a long list leaves the handle as the only way out, and dragging the
   * handle means "discard", not "done".
   */
  footer?: React.ReactNode;
  /**
   * A sub-mode drawn OVER the scroll area, with `children` left mounted
   * underneath. Use it for a step that replaces the sheet's content
   * temporarily — a date picker inside a long filter list.
   *
   * Swapping `children` instead would collapse the scroll content to the
   * sub-mode's height; RN clamps the offset to 0, and the user lands back at
   * the top of a list they were halfway down.
   *
   * It is absolutely positioned, so it cannot make the sheet taller: keep
   * overlay content shorter than the list it covers.
   */
  overlay?: React.ReactNode;
  /**
   * Pinned ABOVE the scroll area — the mirror of `footer`. For a filter or
   * search field that governs the list: scrolling the control that narrows the
   * list out of reach is how you end up hunting a list you were given a way to
   * search.
   */
  header?: React.ReactNode;
  children: React.ReactNode;
  /**
   * Where the sheet's top edge is, in screen pixels, each time it opens or
   * changes height (Options, a forecast), and null once it has gone. A map
   * screen reads it to keep the point the sheet is about above the sheet.
   * Measured from the sheet's own layout, never assumed.
   */
  onTopChange?: (top: number | null) => void;
  /**
   * One height whatever it holds (`sheetSize`), for a sheet whose rail swaps
   * its content: it hangs from the bottom of the screen, so any change of
   * height moves the rail under the thumb. Short content leaves the rest blank.
   */
  steady?: boolean;
  /**
   * Names what `children` is, for a rail pinned in `header`: new content opens
   * at its top, not as far down as the last tab was scrolled.
   */
  scrollKey?: string;
}) {
  const theme = useTheme();
  const styles = useStyles();
  // Every way out, so none can skip the confirm; one at a time, so a double
  // tap before the alert draws raises one.
  const asking = useRef(false);
  const leave = (go: () => void) => {
    if (discard == null) return go();
    if (asking.current) return;
    asking.current = true;
    void confirm(discard).then((discarded) => {
      asking.current = false;
      if (discarded) go();
    });
  };
  const requestClose = () => leave(onClose);

  const insets = useSafeAreaInsets();
  const [scrollLocked, setScrollLocked] = useState(false);
  const scrollLock = useMemo(
    () => ({ setLocked: (locked: boolean) => setScrollLocked(locked) }),
    [],
  );
  // A submit can turn up several errors at once. Each reports itself; the
  // topmost of the frame wins, and the sheet scrolls only when THAT one is out
  // of view — so a live limit appearing under the field being typed in never
  // moves the sheet.
  const scrollRef = useRef<ScrollViewInstance>(null);
  const contentRef = useRef<HostInstance>(null);
  const viewport = useRef({ y: 0, height: 0 });
  const pendingReveal = useRef<{ y: number; height: number } | null>(null);
  const revealError = useMemo(
    () => (target: HostInstance) => {
      const content = contentRef.current;
      if (content == null) return;
      target.measureLayout(content, (_left, top, _width, height) => {
        const pending = pendingReveal.current;
        if (pending != null) {
          if (top < pending.y) pendingReveal.current = { y: top, height };
          return;
        }
        pendingReveal.current = { y: top, height };
        requestAnimationFrame(() => {
          const first = pendingReveal.current;
          pendingReveal.current = null;
          if (first == null) return;
          const { y, height: visible } = viewport.current;
          if (first.y >= y && first.y + first.height <= y + visible) return;
          scrollRef.current?.scrollTo({
            y: Math.max(0, first.y - visible / 2),
            animated: true,
          });
        });
      });
    },
    [],
  );
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [scrollKey]);
  // Keyboard handling is done by hand rather than with KeyboardAvoidingView.
  // KAV's "height" behavior shrinks its own frame, and a sheet that MOUNTS
  // while the IME is already up inherits that shrunk frame and never gets it
  // back — the sheet then floats a nav-bar's height above the screen edge with
  // a stripe of tab bar showing beneath it. Measuring the keyboard ourselves
  // and lifting by exactly that much is deterministic in both orders.
  const keyboardHeight = useKeyboardHeight();
  const keyboardUp = keyboardHeight > 0;
  // Kept mounted through the close animation, then torn down.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const [sheetHeight, setSheetHeight] = useState(0);
  const notifyClosed = useEffectEvent(() => onClosed?.());
  const [progress] = useState(() => new Animated.Value(0));
  const reduced = useReducedMotionRef();
  // The modal's own height: the dock's content is two of these tall, so the
  // sheet can be dragged fully off the bottom edge, and it caps the sheet.
  const [viewportHeight, setViewportHeight] = useState(SHEET_TRAVEL);
  const outerRef = useRef<ScrollViewInstance>(null);
  const reportTop = useEffectEvent((top: number | null) => onTopChange?.(top));
  const top =
    visible && mounted && sheetHeight > 0
      ? viewportHeight - keyboardHeight - sheetHeight
      : null;
  useEffect(() => {
    reportTop(top);
  }, [top]);
  // The outer scroll as last reported; the sheet is pulled down by however far
  // that is from its end. `touching`: a finger is dragging it. `dragged`: a
  // finger has, since it last settled. `closing`: the drag has asked to close
  // and the owner has not answered yet; springing back meanwhile would fight
  // the slide out. `seated`: it has been seen at its open position since it
  // mounted, which the slide in waits for.
  const pull = useRef({
    content: 0,
    viewport: 0,
    y: 0,
    last: 0,
    touching: false,
    dragged: false,
    closing: false,
    seated: false,
    // The finger that is down landed on content scrolled away from its top:
    // the sheet stays put for the whole drag (`sheetPins`). `startedAway` is
    // what the content saw of that touch, read by the dock when the touch
    // reaches it.
    pinned: false,
    startedAway: false,
  });
  // How far the drag has taken the sheet down, before the lift.
  const rawPull = () =>
    Math.max(0, pull.current.content - pull.current.viewport - pull.current.y);
  const pulled = () =>
    sheetPulled({
      pull: rawPull(),
      scrolled: viewport.current.y,
      pinned: pull.current.pinned,
    });

  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The settle runs from a timer, so it reads the current props through a ref.
  const settleRef = useRef(() => {});
  const [scroll] = useState(() => {
    const outerY = new Animated.Value(0);
    const outerContent = new Animated.Value(0);
    const outerViewport = new Animated.Value(0);
    const innerY = new Animated.Value(0);
    // 1 while the sheet is pinned (`sheetPins`), 0 otherwise.
    const pinned = new Animated.Value(0);
    const free = pinned.interpolate({
      inputRange: [0, 1],
      outputRange: [1, 0],
    });
    // All three from ONE scroll event, so the pull is never computed from a
    // new offset and an old size (a sheet that shrinks is clamped at once).
    const pullNode = Animated.subtract(
      Animated.subtract(outerContent, outerViewport),
      outerY,
    );
    // min(innerY, pull), written as innerY - max(innerY - pull, 0): the
    // native driver has no min of two values.
    const lift = Animated.subtract(
      innerY,
      Animated.subtract(innerY, pullNode).interpolate({
        inputRange: [0, 1],
        outputRange: [0, 1],
        extrapolateLeft: "clamp",
      }),
    );
    // What raises the sheet: the lift, or the whole pull when pinned, which
    // cancels the hand-off exactly (the sheet is DRAWN pull lower). The
    // content's frame is held back only by the lift: pinned, its scroll is
    // not covering for a sheet that moved.
    const hold = Animated.multiply(free, lift);
    const raise = Animated.add(hold, Animated.multiply(pinned, pullNode));
    return {
      outerY,
      innerY,
      pinned,
      values: [outerY, outerContent, outerViewport, innerY, pinned],
      hold,
      raise,
      onOuterScroll: Animated.event(
        [
          {
            nativeEvent: {
              contentOffset: { y: outerY },
              contentSize: { height: outerContent },
              layoutMeasurement: { height: outerViewport },
            },
          },
        ],
        { useNativeDriver: true },
      ),
      onInnerScroll: Animated.event(
        [{ nativeEvent: { contentOffset: { y: innerY } } }],
        { useNativeDriver: true },
      ),
    };
  });
  const pin = (next: boolean) => {
    pull.current.pinned = next;
    scroll.pinned.setValue(next ? 1 : 0);
  };
  const settleSoon = () => {
    if (settleTimer.current != null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => settleRef.current(), SETTLE_MS);
  };
  const [slideIn] = useState(
    () => () =>
      Animated.timing(progress, {
        toValue: 1,
        duration: reduced.current ? 0 : 220,
        useNativeDriver: true,
      }).start(),
  );
  // Asked whenever the offset or the size is reported: either can be the
  // last to arrive.
  const seat = () => {
    if (pull.current.seated || !sheetSeated(pull.current)) return;
    pull.current.seated = true;
    if (visible) slideIn();
  };
  // The jump to the end does nothing until the sheet's size has reached the
  // native view, a frame or more after it is reported here, so it is repeated
  // until it lands. Left to the settle, the sheet would scroll into place
  // with an animation nobody could see before it slid in.
  const chase = (frames: number) => {
    requestAnimationFrame(() => {
      if (pull.current.seated || frames === 0) return;
      outerRef.current?.scrollToEnd({ animated: false });
      chase(frames - 1);
    });
  };
  const moved = useEffectEvent(() => {
    seat();
    // The pinned sheet's hand-off is scrolled back as it happens, in the
    // frames the scroll is already reporting. Left until the finger is up, the
    // dock is still in motion under the sheet's next touch (the dock takes that
    // drag and spends it on the hand-off, so the first swipe does nothing), and
    // the jump back lands a frame ahead of the dock's own redraw (the sheet
    // drops for a frame). The sheet is not freed here: the fling the hand-off
    // started goes on after the finger is up, and would carry a freed sheet
    // down and close it. `settle` frees it once the scroll is quiet.
    // Guard: `sheetPull.test.ts`.
    if (sheetUnwinds({ pinned: pull.current.pinned, pull: rawPull() }))
      outerRef.current?.scrollToEnd({ animated: false });
    const now = pulled();
    const sinking = now > pull.current.last;
    pull.current.last = now;
    // A flick: the fling has carried it far enough, so go now. Only on the
    // way DOWN: a sheet flicked back up is on its way to staying open.
    if (
      !pull.current.touching &&
      pull.current.dragged &&
      sinking &&
      now > DISMISS_DISTANCE
    )
      settleRef.current();
    else settleSoon();
  });
  // What the native driver is doing with the two offsets, for the settle.
  // Listened to afresh each time the sheet mounts: the native side of a value
  // is rebuilt with the scroll view it is driven by, and a listener from the
  // last opening then hears nothing, which leaves the release rule reading the
  // offsets of the previous drag.
  useEffect(() => {
    if (!mounted) {
      pull.current.seated = false;
      pull.current.content = 0;
      return;
    }
    const outer = scroll.outerY.addListener(({ value }) => {
      pull.current.y = value;
      moved();
    });
    const inner = scroll.innerY.addListener(({ value }) => {
      viewport.current = { ...viewport.current, y: value };
      moved();
    });
    return () => {
      scroll.outerY.removeListener(outer);
      scroll.innerY.removeListener(inner);
    };
  }, [mounted, scroll]);

  useEffect(() => {
    if (visible) {
      // A sheet reopened while still sliding out is wherever it was dragged to.
      pull.current.touching = false;
      pull.current.dragged = false;
      pull.current.closing = false;
      pull.current.startedAway = false;
      pull.current.pinned = false;
      // Not known until the first scroll event: read as "at rest".
      pull.current.y = Number.POSITIVE_INFINITY;
      pull.current.last = 0;
      viewport.current = { ...viewport.current, y: 0 };
      for (const value of scroll.values) value.setValue(0);
      outerRef.current?.scrollToEnd({ animated: false });
      // A sheet that has just mounted is a screen below its place until its
      // size reaches the native scroll view and the jump to the end lands
      // (`moved`). Sliding in before that would slide nothing: the sheet
      // would appear all at once when the jump landed.
      if (pull.current.seated) slideIn();
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: reduced.current ? 0 : 180,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      setMounted(false);
      setSheetHeight(0);
      notifyClosed();
    });
  }, [progress, reduced, scroll, slideIn, visible]);

  useEffect(() => {
    settleRef.current = () => {
      if (!visible || pull.current.touching || pull.current.closing) return;
      // The jump to the end reported nothing (it was there already): the
      // sheet must not wait for ever behind an invisible backdrop.
      if (!pull.current.seated && pull.current.content > 0) {
        pull.current.seated = true;
        slideIn();
      }
      // The hand-off a pinned drag took is undone where nobody sees it (the
      // sheet is drawn at rest throughout); the sheet is unpinned once it is.
      // `dragged` stays set until then, or the unpin would never be asked.
      if (pull.current.pinned) {
        const quiet = sheetPinAfterQuiet({
          pinned: true,
          touching: false,
          dragged: pull.current.dragged,
          pull: rawPull(),
        });
        if (quiet === "undo")
          outerRef.current?.scrollToEnd({ animated: false });
        else if (quiet === "unpin") {
          pull.current.dragged = false;
          pin(false);
        }
        return;
      }
      const outcome = sheetRelease({
        pulled: pulled(),
        dragged: pull.current.dragged,
      });
      pull.current.dragged = false;
      // Fold the lift into the real offsets: the sheet's scroll takes it, the
      // content's gives it up, and nothing moves on screen. Not on the way
      // out, where the sheet should leave from where it is.
      const lift = Math.min(rawPull(), viewport.current.y);
      if (outcome !== "close" && lift > 0) {
        outerRef.current?.scrollTo({
          y: pull.current.y + lift,
          animated: false,
        });
        scrollRef.current?.scrollTo({
          y: viewport.current.y - lift,
          animated: false,
        });
      }
      if (outcome === "close" && closable && discard != null) {
        // The confirm is asynchronous and the owner answers by closing or not:
        // put the sheet back now, so it never waits off-screen behind it.
        outerRef.current?.scrollToEnd({ animated: true });
        requestClose();
      } else if (outcome === "close" && closable) {
        pull.current.closing = true;
        onClose();
      } else if (outcome === "snap" || outcome === "close")
        outerRef.current?.scrollToEnd({ animated: true });
    };
    // The owner has answered a close the drag asked for by rendering this
    // sheet still open (a sub-mode going back to its form, a form going back
    // to its list): put it back, or it sits where the finger left it, off the
    // screen, with its backdrop still taking every touch. Not on a timer: a
    // slow phone can take longer than any sensible wait to close, and the
    // spring back would fight the slide out.
    if (pull.current.closing && visible) {
      pull.current.closing = false;
      settleSoon();
    }
  });
  useEffect(
    () => () => {
      if (settleTimer.current != null) clearTimeout(settleTimer.current);
    },
    [],
  );
  // Both scroll views report the drag: whichever one the finger landed in owns
  // the touch, and the inner one moves the sheet through the outer.
  const dragHandlers = {
    onScrollBeginDrag: () => {
      pull.current.touching = true;
      pull.current.dragged = true;
    },
    onScrollEndDrag: () => {
      pull.current.touching = false;
      settleSoon();
    },
  };

  if (!mounted) return null;

  const translateY = Animated.subtract(
    progress.interpolate({
      inputRange: [0, 1],
      outputRange: [SHEET_TRAVEL, 0],
    }),
    scroll.raise,
  );

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={closable ? requestClose : () => {}}
    >
      <Animated.View
        style={[styles.backdrop, { opacity: progress }]}
        pointerEvents="none"
      />
      <Animated.ScrollView
        ref={outerRef}
        style={styles.dock}
        // Not a scroll container to a screen reader: its one job is the drag.
        importantForAccessibility="no"
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        bounces={false}
        keyboardShouldPersistTaps="handled"
        // A constant height, whatever the sheet's own: see "Anchored" above.
        contentContainerStyle={{
          minHeight: 2 * Math.max(SHEET_TRAVEL, viewportHeight),
        }}
        // A child that owns the touch (SheetScrollLock) owns it against the
        // sheet's drag too.
        scrollEnabled={!scrollLocked}
        // Every frame: the lift is driven from these events.
        scrollEventThrottle={1}
        onLayout={(event) => {
          const { height } = event.nativeEvent.layout;
          pull.current.viewport = height;
          // The layout comes back in single precision: an exact comparison
          // would re-render every sheet once for a millionth of a point.
          if (Math.abs(height - viewportHeight) >= 1) setViewportHeight(height);
          settleSoon();
        }}
        // The rest position is the END of the scroll, and that moves whenever
        // the sheet changes height (the keyboard, a sub-mode). The jump here
        // can land before the new size has reached the native view, which
        // leaves the sheet short of open; the settle that follows measures and
        // finishes the job.
        onContentSizeChange={(_width, height) => {
          pull.current.content = height;
          seat();
          if (!sheetReseats({ visible, touching: pull.current.touching }))
            return;
          outerRef.current?.scrollToEnd({ animated: false });
          chase(30);
          settleSoon();
        }}
        onScroll={scroll.onOuterScroll}
        // A drag that ends in a cancel never reports its end; the next touch
        // clears it, so the sheet cannot stay parked where it was left.
        onTouchStart={(event) => {
          // A second finger decides nothing: it would pin or free the sheet
          // under the first.
          if (event.nativeEvent.touches.length > 1) return;
          pull.current.touching = false;
          pull.current.closing = false;
          // The content's own touch arrives here after it has had its say.
          // A finger away from the content (the handle, the title) always
          // drags the sheet.
          const next = sheetPinAfterTouch({
            startedAway: pull.current.startedAway,
            pinned: pull.current.pinned,
            pull: rawPull(),
          });
          pull.current.startedAway = false;
          if (next !== pull.current.pinned) pin(next);
          settleSoon();
        }}
        {...dragHandlers}
      >
        {/* The screen-reader dismiss. A one-finger drag is a gesture TalkBack
            and VoiceOver claim for their own navigation, so the sheet's drag is
            not operable by either — this labelled Pressable is, and it is the
            only announced way out of a sheet apart from the OS back gesture. */}
        <Pressable
          style={styles.spacer}
          accessibilityRole="button"
          accessibilityLabel={t`Close ${title}`}
          onPress={closable ? requestClose : undefined}
        />
        {/* Keyboard-aware: a sheet containing a TextInput must ride above the
            keyboard, or the field it exists to expose is the one thing hidden.
            The bottom inset is dropped while the keyboard is up — the keyboard
            already covers the nav bar, so keeping it leaves a dead band. */}
        <Held visible={visible}>
          <Animated.View
            style={[
              styles.sheet,
              {
                marginBottom: keyboardHeight,
                // Lifting a tall sheet by the keyboard height would push its TOP
                // off the screen, taking whatever field is up there with it — the
                // exact field the user just tapped. Cap the height to what is left
                // above the keyboard instead, and let the inner ScrollView pan.
                ...sheetSize({
                  viewport: viewportHeight,
                  keyboard: keyboardHeight,
                  topInset: insets.top + spacing(2),
                  steady,
                }),
                paddingBottom: spacing(3) + (keyboardUp ? 0 : insets.bottom),
                transform: [{ translateY }],
              },
            ]}
            onLayout={(event) =>
              setSheetHeight(event.nativeEvent.layout.height)
            }
          >
            {/* Hidden from assistive tech rather than labelled: announcing
              "Drag down to close" is an instruction a screen reader cannot
              carry out — the one-finger drag never reaches the sheet.
              Announcing an action that cannot be performed is worse than
              announcing nothing; the backdrop above carries the real one. */}
            <View
              style={styles.handleHit}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <View style={styles.handle} />
            </View>
            {/* A way out you can SEE, top right, every time (UX §3): the drag, the
              backdrop and the system back are gestures, and a gesture is not a
              way out. Back, when there is one, sits on the same line at the
              left: a sub-mode's title IS what you are going back from, and a
              header slot may be empty, which leaves the arrow floating on its
              own row looking like a stray control. */}
            <View style={styles.titleRow}>
              {onBack ? (
                <IconButton
                  icon="back"
                  accessibilityLabel={t`Back`}
                  onPress={() => leave(onBack)}
                />
              ) : null}
              <Text style={styles.title} accessibilityRole="header">
                {title}
              </Text>
              <IconButton
                icon="close"
                accessibilityLabel={t`Close`}
                color={theme.text}
                disabled={!closable}
                onPress={requestClose}
                disabledReason={t`Finish what is running first`}
              />
            </View>
            {header != null ? (
              <View style={styles.header}>{header}</View>
            ) : null}
            {/* flexShrink so the scroll area yields to the pinned footer under
              the sheet's maxHeight cap. Without it this wrapper claims the
              full content height and pushes the footer off-screen. */}
            <View style={[styles.scrollArea, steady && styles.fill]}>
              {/* Pushed down by the lift its sheet is raised by, so it stays
                put on screen (see the top of the file). */}
              <Animated.View
                style={[
                  styles.scrollHold,
                  steady && styles.fill,
                  { transform: [{ translateY: scroll.hold }] },
                ]}
              >
                <Animated.ScrollView
                  ref={scrollRef}
                  // Held below its place while lifted, it must still draw the
                  // rows above its own top edge; `scrollArea` does the clipping.
                  style={styles.scroll}
                  onLayout={(event) => {
                    viewport.current = {
                      ...viewport.current,
                      height: event.nativeEvent.layout.height,
                    };
                  }}
                  onScroll={scroll.onInnerScroll}
                  scrollEventThrottle={1}
                  contentContainerStyle={styles.scrollContent}
                  showsVerticalScrollIndicator={false}
                  // Without this the FIRST tap on any control while a field is
                  // focused only drops the keyboard, and the button fires on the
                  // second press: "Save didn't save". The screen's list behind the
                  // sheet needs it too, since the Modal is still its child for
                  // touches. Guard: screenKeyboardTaps.test.ts.
                  keyboardShouldPersistTaps="handled"
                  // What this cannot scroll goes to the sheet's drag (see the top
                  // of the file).
                  nestedScrollEnabled
                  // A drag that starts on content scrolled away from its top
                  // never moves the sheet (`sheetPins`).
                  onTouchStart={(event) => {
                    if (event.nativeEvent.touches.length > 1) return;
                    pull.current.startedAway = sheetPins({
                      scrolled: viewport.current.y,
                    });
                  }}
                  {...dragHandlers}
                  // Frozen while a sub-mode covers it: a drag on the overlay must
                  // not scroll the list hidden behind it. Frozen too while a child
                  // owns the current touch (SheetScrollLock).
                  scrollEnabled={overlay == null && !scrollLocked}
                >
                  <SheetScrollLock.Provider value={scrollLock}>
                    <SheetErrorReveal.Provider value={revealError}>
                      {/* The frame an error measures itself against. Not
                      collapsable, or Android flattens it away. */}
                      <View
                        ref={contentRef}
                        collapsable={false}
                        style={styles.content}
                      >
                        {children}
                      </View>
                    </SheetErrorReveal.Provider>
                  </SheetScrollLock.Provider>
                </Animated.ScrollView>
              </Animated.View>
              {overlay != null ? (
                <View style={styles.overlay}>{overlay}</View>
              ) : null}
            </View>
            {footer != null ? (
              <View style={styles.footer}>{footer}</View>
            ) : null}
          </Animated.View>
        </Held>
      </Animated.ScrollView>
      {/* The Modal covers the shell's toast host, so a toast raised while the
          sheet is up (a copy, a save) is drawn here instead. */}
      {visible ? <ToastHost /> : null}
    </Modal>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  header: { paddingBottom: spacing(1) },
  scrollArea: { flexShrink: 1, overflow: "hidden" },
  scrollHold: { flexShrink: 1 },
  // A steady sheet's blank space goes above its footer, not below it.
  fill: { flexGrow: 1 },
  scroll: { overflow: "visible" },
  // Opaque, so the list it covers doesn't ghost through.
  overlay: { ...StyleSheet.absoluteFill, backgroundColor: theme.page },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: scrim.light },
  dock: { flex: 1 },
  // Takes whatever the sheet leaves of the dock's constant height.
  spacer: { flexGrow: 1 },
  sheet: {
    backgroundColor: theme.page,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing(2),
  },
  handleHit: { alignItems: "center", paddingVertical: spacing(1.5) },
  handle: {
    width: 44,
    height: 5,
    borderRadius: radius.pill,
    backgroundColor: theme.lineStrong,
    opacity: opacity.disabled,
  },
  // The row owns the bottom gap, so the arrow, the words and the × stay on a
  // single baseline. The × hangs into the sheet's padding to meet its corner.
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
    marginBottom: spacing(1),
    marginRight: -spacing(1),
  },
  title: {
    ...textRole.heading,
    flex: 1,
    color: theme.text,
  },
  scrollContent: { paddingBottom: spacing(2) },
  // What a sheet stacks gets the rows' gap without a wrapper of its own
  // (shared/DESIGN.md §10). Guard: kit.test.ts.
  content: { gap: spacing(1) },
  // Hairline above the pinned action, so it reads as attached to the sheet
  // rather than floating over the last row.
  footer: {
    paddingTop: spacing(1.5),
    borderTopWidth: 1,
    borderTopColor: theme.line,
  },
}));

/**
 * What an owner returns while it has nothing to show, in place of null. It
 * must be the root of what the owner returns when open too: React then keeps
 * the one sheet, which slides out still drawing what it last held. Null
 * unmounts the sheet, and it vanishes with no animation.
 * Guard: `sheetPull.test.ts`.
 */
export const closedSheet = (
  <BottomSheet visible={false} onClose={() => {}} title="">
    {null}
  </BottomSheet>
);
