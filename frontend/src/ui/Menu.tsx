import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useBackLayer } from "./backLayers";
import { IconButton } from "./Button";
import { Icon, type Glyph } from "./Icon";
import { useAnchoredPosition, type Placement } from "./floating";
import { nextEnabledIndex } from "./rovingFocus";
import { useEscape } from "./useEscape";
import classes from "./Menu.module.css";
import { t } from "@logjam/shared";

export type MenuItem = {
  id: string;
  label: string;
  icon?: Glyph;
  onSelect: () => void;
  danger?: boolean;
  /** A keyboard shortcut, shown right-aligned. */
  hint?: string;
  /** A count, shown right-aligned as a badge. The badge is hidden from
   *  assistive tech, so put the count in `accessibleLabel`. */
  badge?: number;
  /** The item's accessible name when it must say more than `label`. */
  accessibleLabel?: string;
  disabled?: boolean;
  /** Offered but not yet runnable, and why (shared/DESIGN.md §5): the item
   *  stays in the arrow keys' path, says the reason beside its label and in
   *  its name, and selecting it does nothing. */
  disabledReason?: string;
};

export type MenuEntry = MenuItem | { id: string; separator: true };

const isItem = (entry: MenuEntry): entry is MenuItem => !("separator" in entry);

export type MenuTriggerProps = {
  ref: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls": string;
};

/** Show or hide a manual popover to match React state. */
function useTopLayer(open: boolean, ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const shown = element.matches(":popover-open");
    if (open && !shown) element.showPopover();
    if (!open && shown) element.hidePopover();
  }, [open, ref]);
}

/** How long after a press is released its click can still arrive. The click
 *  follows the release at once; this is only slack. */
const CLICK_AFTER_RELEASE_MS = 400;

/** Whether the press being clicked just closed a panel over the map: see
 *  `takeDismissingPress`. Cleared by `forget` once the press is released and
 *  its click has had time to come (a drag, a touch pan, a right-click that
 *  never clicks), or by the next press. So a later click with no press before
 *  it (Enter or Space on a focused button, a screen reader's activation) is
 *  never taken for it. */
let pressDismissed = false;
let forget: (() => void) | null = null;

function markDismissingPress() {
  forget?.();
  pressDismissed = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const released = () => {
    window.removeEventListener("pointerup", released, true);
    window.removeEventListener("pointercancel", released, true);
    timer = setTimeout(clear, CLICK_AFTER_RELEASE_MS);
  };
  const clear = () => {
    clearTimeout(timer);
    window.removeEventListener("pointerdown", clear, true);
    window.removeEventListener("pointerup", released, true);
    window.removeEventListener("pointercancel", released, true);
    pressDismissed = false;
    forget = null;
  };
  forget = clear;
  window.addEventListener("pointerdown", clear, true);
  window.addEventListener("pointerup", released, true);
  window.addEventListener("pointercancel", released, true);
}

/** True once, for the map click that ends a press which just closed a panel
 *  (a map point panel, the Tools tray): that click must not ask about a new
 *  point. It is the map's to read and nothing else's: a click on a route, a
 *  place or a gauge under the same press still acts on it. */
export function takeDismissingPress(): boolean {
  const was = pressDismissed;
  if (was) forget?.();
  return was;
}

/** Whether the press now in progress closed a panel over the map, without
 *  spending it: a panel's `onClose` asks, to tell that press from Back, Escape
 *  or its ×, which no click on the map follows. */
export function isDismissingPress(): boolean {
  return pressDismissed;
}

/** Close on a pointer press outside both the floating element and its anchor.
 *  The anchor is excluded so pressing the trigger toggles rather than closing
 *  and reopening in one click. With `suppressAskWithin`, a press that lands
 *  inside that element (the map) closes the panel and is marked, so the map
 *  does not read the click it ends in as a new question
 *  (`takeDismissingPress`); the click still reaches whatever is under it. */
export function useOutsidePress(
  open: boolean,
  refs: RefObject<HTMLElement | null>[],
  onOutside: () => void,
  suppressAskWithin: Element | null = null,
) {
  const handleOutside = useEffectEvent(onOutside);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (refs.some((ref) => ref.current?.contains(target))) return;
      // A modal dialog opened from inside (a help button's Dialog) portals
      // out of the floating element; pressing it is not pressing outside.
      // One the floating element itself sits in is a different matter.
      const modal = (target as Element).closest?.("dialog[open]");
      if (
        modal &&
        !refs.some((ref) => ref.current && modal.contains(ref.current))
      )
        return;
      // Marked first, so the close it causes can tell it from Back or Escape
      // (`isDismissingPress`).
      if (suppressAskWithin?.contains(target)) markDismissingPress();
      handleOutside();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs are stable objects
  }, [open]);
}

/**
 * A menu of verbs behind a trigger — the row's ⋯, the hero's Add. WAI-ARIA menu
 * button: arrows move, Home/End jump, Escape closes and returns focus to the
 * trigger, Tab leaves. It floats in the top layer, so a list's overflow never
 * clips it.
 */
export function Menu({
  label,
  title,
  entries,
  placement = "bottom-start",
  trigger,
}: {
  /** The menu's accessible name. */
  label: string;
  /** An optional visible heading — the thing the verbs act on. */
  title?: string;
  entries: readonly MenuEntry[];
  placement?: Placement;
  trigger: (props: MenuTriggerProps) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const items = entries.filter(isItem);

  useTopLayer(open, menuRef);
  useAnchoredPosition(open, triggerRef, menuRef, placement);
  useOutsidePress(open, [menuRef, triggerRef], () => setOpen(false));

  useLayoutEffect(() => {
    if (!open) return;
    const first = items.findIndex((item) => !item.disabled);
    itemRefs.current[first]?.focus();
    // Focus once per opening, not on every entries change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const from = itemRefs.current.findIndex(
      (item) => item === document.activeElement,
    );
    const to = nextEnabledIndex(
      items.map((item) => Boolean(item.disabled)),
      from,
      event.key,
    );
    if (to == null) return;
    event.preventDefault();
    itemRefs.current[to]?.focus();
  }

  return (
    <>
      {trigger({
        ref: triggerRef,
        onClick: () => setOpen((current) => !current),
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": menuId,
      })}
      <div
        ref={menuRef}
        id={menuId}
        popover="manual"
        role="menu"
        aria-label={label}
        tabIndex={-1}
        className={classes.menu}
        onKeyDown={onKeyDown}
      >
        {title && (
          <div className={classes.title} aria-hidden>
            {title}
          </div>
        )}
        {entries.map((entry) => {
          if (!isItem(entry))
            return (
              <div
                key={entry.id}
                role="separator"
                className={classes.separator}
              />
            );
          const index = items.indexOf(entry);
          const reason = entry.disabledReason;
          return (
            <button
              key={entry.id}
              ref={(item) => {
                itemRefs.current[index] = item;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-label={
                entry.accessibleLabel ??
                (reason ? `${entry.label}, ${reason}` : undefined)
              }
              disabled={entry.disabled}
              aria-disabled={reason ? true : undefined}
              className={[classes.item, entry.danger && classes.danger]
                .filter(Boolean)
                .join(" ")}
              onClick={() => {
                if (reason) return;
                close();
                entry.onSelect();
              }}
            >
              {entry.icon && (
                <Icon idea={entry.icon} size={16} className={classes.glyph} />
              )}
              <span className={classes.label}>{entry.label}</span>
              {/* Load-bearing: without it the badge glues "Inbox10" together,
                  and axe's label-content-name-mismatch finds that the
                  accessible label ("Inbox, 10 unread") does not contain it
                  (e2e/a11y.spec.ts). It renders no gap: .item is a flex row,
                  which drops whitespace. */}{" "}
              {reason && <span className={classes.hint}>{reason}</span>}
              {entry.hint && <kbd className={classes.hint}>{entry.hint}</kbd>}
              {entry.badge != null && entry.badge > 0 && (
                <span className={classes.badge} aria-hidden>
                  {entry.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </>
  );
}

/**
 * A non-modal panel floating beside a control — the map's Layers. Escape or its
 * close button (top right) dismisses it and focus returns to the control.
 *
 * A press OUTSIDE it (the map included) dismisses it only when the caller
 * asks with `dismissOnOutsidePress`: every panel in Logjam Web closes when you
 * look away, and one that hangs around reads as stuck. The press is never
 * swallowed, so focus goes where the user pressed and a click acts on what it
 * landed on; `suppressAskWithin` only stops the map reading it as a new
 * question.
 */
export function Popover({
  open,
  onClose,
  anchorRef,
  label,
  placement = "bottom-end",
  className,
  fit = false,
  dismissOnOutsidePress = false,
  suppressAskWithin = null,
  onEscape,
  closeButton = true,
  docked = false,
  panelRef,
  children,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  placement?: Placement;
  className?: string;
  /** Hug the contents instead of the Layers list's width: a value picker's
   *  panel is as wide as its swatches and no wider. Declared here, beside the
   *  default it replaces, because a caller's own `width` loses to it whenever
   *  the kit's stylesheet happens to load last. */
  fit?: boolean;
  /** Close when something outside it (and outside its anchor) is pressed. */
  dismissOnOutsidePress?: boolean;
  /** With `dismissOnOutsidePress`: a press inside this element (the map)
   *  closes the panel and the click it ends in asks about no new point, so
   *  looking away from one never opens another. It still reaches a route,
   *  place or gauge under it, and a press elsewhere closes and acts as ever. */
  suppressAskWithin?: Element | null;
  /** Escape undoes one layer of the panel's own, and this is told first;
   *  without it Escape closes the panel and returns focus to the anchor. */
  onEscape?: () => void;
  /** The × at the top right (UX §3: every surface carries its way out). Off
   *  only for a popover whose own header already ends in one, and for a map
   *  point panel at desktop width, which is left by a press outside it and by
   *  Escape. */
  closeButton?: boolean;
  /** Sit at the bottom of the screen, full width, above the tab bar
   *  (`--bottom-nav-height`), as tall as its contents up to a cap and
   *  scrolling past it, wherever the anchor is: the same contents draw the
   *  same panel wherever the user pressed (a phone's map point and gauge
   *  panels). The anchor then only takes focus back and is excluded from an
   *  outside press. Guard: Menu.test.tsx ("a docked Popover"). */
  docked?: boolean;
  /** The panel's own element, for a caller that measures it (a docked panel's
   *  top, to keep the point it is about above it). */
  panelRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLElement>(null);
  const ref = panelRef ?? ownRef;
  useTopLayer(open, ref);
  // A panel scrolls its own contents rather than outgrow the room it opened in.
  useAnchoredPosition(
    open && !docked,
    anchorRef,
    ref,
    placement,
    undefined,
    true,
  );
  // The anchor is excluded inside the hook, so pressing the trigger toggles
  // rather than closing and reopening in one gesture.
  useOutsidePress(
    open && dismissOnOutsidePress,
    [ref, anchorRef],
    onClose,
    suppressAskWithin,
  );
  const escape = () => {
    if (onEscape) return onEscape();
    onClose();
    anchorRef.current?.focus();
  };
  useEscape(open ? ref : null, escape);
  // A docked panel is a sheet over the map: a phone's Back undoes what Escape
  // does. A floating one is left by pressing away, as ever.
  useBackLayer(open && docked, "overlay", escape);

  useLayoutEffect(() => {
    if (open) ref.current?.focus();
  }, [open, ref]);

  return (
    <section
      ref={ref}
      popover="manual"
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={[
        classes.popover,
        fit && classes.fit,
        fit && !closeButton && classes.bare,
        docked && classes.docked,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {open && closeButton && (
        <div className={classes.bar}>
          <IconButton
            icon="close"
            label={t`Close`}
            onClick={() => {
              onClose();
              anchorRef.current?.focus();
            }}
          />
        </div>
      )}
      {open && children}
    </section>
  );
}
