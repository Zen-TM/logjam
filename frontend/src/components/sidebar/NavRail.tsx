import { Fragment, type MouseEvent, type Ref } from "react";
import { labelWithBadge, NAV_MAP, NAV_MORE, t } from "@logjam/shared";
import type { PanelId } from "./panels";
import { isDraftPanel } from "./panels";
import {
  partitionNavItems,
  tabOf,
  type NavBadgeCounts,
  type NavTab,
} from "./navItems";
import { useIsMobile } from "../../useIsMobile";
import BrandMark from "../brand/BrandMark";
import { Icon, type Glyph } from "../../ui";
import classes from "./NavRail.module.css";

/** One destination: an icon in a pill over its label. The active page fills the
 *  pill with the accent — the only filled thing on the rail. */
function NavButton({
  label,
  icon,
  active,
  count,
  badgeNoun,
  onClick,
  ref,
  ...rest
}: {
  label: string;
  icon: Glyph;
  active: boolean;
  count: number;
  badgeNoun?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">) {
  return (
    <button
      ref={ref}
      type="button"
      className={classes.item}
      data-active={active}
      aria-label={labelWithBadge(label, count, badgeNoun)}
      onClick={onClick}
      {...rest}
    >
      <span className={classes.pill}>
        <Icon idea={icon} size={22} />
      </span>
      <span className={classes.label}>{label}</span>
      {/* Load-bearing: without it the badge glues "Inbox10" together, and
          axe's label-content-name-mismatch finds that the accessible name
          ("Inbox, 10 unread") does not contain it (e2e/a11y.spec.ts). It
          renders no gap: .item is a column flex, which drops whitespace. */}{" "}
      {count > 0 && (
        <span className={classes.badge} aria-hidden>
          {count}
        </span>
      )}
    </button>
  );
}

/**
 * The page nav. A fixed 84px rail on desktop — every page labelled, the active
 * one filled — and Logjam GPS's tab bar on narrow web (Map · Places · Trips ·
 * Ways · More, a page). Desktop: pressing the open page's button closes it. Narrow: a
 * page fills the phone, so a tab opens its page at the root (pressed again it
 * returns there) and the Map tab closes whatever is open.
 */
function NavRail({
  activePanel,
  litTab,
  inert = false,
  onPanelChange,
  badgeCounts,
}: {
  activePanel: PanelId | null;
  /** The tab to light, when it is not the open page's own: a place opened from
   *  a pin lights Map, from a trip lights Trips (`pageStack.ts`). */
  litTab?: NavTab;
  /** A map flow is running (`mapFlowActive` in App): the nav is dimmed and
   *  does nothing, so it cannot swap the page or tool the flow came from. */
  inert?: boolean;
  onPanelChange: (panel: PanelId | null) => void;
  badgeCounts: NavBadgeCounts;
}) {
  const isNarrow = useIsMobile();
  const { railItems, spacerAfterIndex } = partitionNavItems(isNarrow);

  const toggle = (id: PanelId, event?: MouseEvent) => {
    onPanelChange(activePanel === id && !isNarrow ? null : id);
    // Opened from the keyboard (a click event's detail is 0 then): carry focus
    // into the panel, so its controls are one Tab away, not past every rail stop.
    if (activePanel !== id && event?.detail === 0)
      requestAnimationFrame(() => document.getElementById("panel")?.focus());
  };

  // The tab a page sits on: a place's page lights Places, a trip's Trips.
  const lit = litTab ?? tabOf(activePanel);
  const items = railItems.map((item, index) => {
    const active = isNarrow ? lit === item.id : activePanel === item.id;
    return (
      <Fragment key={item.id}>
        <NavButton
          label={item.label}
          icon={item.icon}
          active={active}
          aria-current={active ? "page" : undefined}
          count={badgeCounts[item.id] ?? 0}
          badgeNoun={item.badgeNoun}
          onClick={(event) => toggle(item.id, event)}
        />
        {index === spacerAfterIndex && <div className={classes.spacer} />}
      </Fragment>
    );
  });

  if (!isNarrow) {
    return (
      <nav className={classes.rail} aria-label={t`Pages`} inert={inert}>
        <div className={classes.brand}>
          <BrandMark className={classes.brandMark} />
        </div>
        {items}
      </nav>
    );
  }

  // Map is lit with nothing open, a drawing tool's sheet peeked (its own × asks
  // first, so there is nothing for Map to close) and a place opened from a pin.
  // Pressed with a page open it closes the page, lit or not.
  const onMap = lit === "map";
  const pageOpen = activePanel !== null && !isDraftPanel(activePanel);
  // Unread Inbox rows only, as on Logjam GPS: an invite is also an unread row,
  // so counting Plans too would count it twice. Plans' own badge is on its row.
  const moreCount = badgeCounts.inbox ?? 0;
  return (
    <nav className={classes.tabs} aria-label={t`Pages`} inert={inert}>
      <NavButton
        label={NAV_MAP.label}
        icon={NAV_MAP.icon}
        active={onMap}
        aria-current={onMap ? "page" : undefined}
        count={0}
        onClick={() => {
          if (pageOpen || !onMap) onPanelChange(null);
        }}
      />
      {items}
      <NavButton
        label={NAV_MORE.label}
        icon={NAV_MORE.icon}
        active={lit === "more"}
        aria-current={lit === "more" ? "page" : undefined}
        count={moreCount}
        onClick={(event) => toggle("more", event)}
      />
    </nav>
  );
}

export default NavRail;
