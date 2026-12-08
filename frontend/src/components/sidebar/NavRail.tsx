import { Fragment, type MouseEvent, type Ref } from "react";
import { labelWithBadge, NAV_MAP, NAV_MORE, t } from "@logjam/shared";
import type { PanelId } from "./panels";
import { partitionNavItems, tabOf, type NavBadgeCounts } from "./navItems";
import { useIsMobile } from "../../useIsMobile";
import BrandMark from "../brand/BrandMark";
import { Menu, Icon, type Glyph } from "../../ui";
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
 * Ways · More). Desktop: pressing the open page's button closes it. Narrow: a
 * page fills the phone, so a tab opens its page at the root (pressed again it
 * returns there) and the Map tab closes whatever is open.
 */
function NavRail({
  activePanel,
  onPanelChange,
  badgeCounts,
}: {
  activePanel: PanelId | null;
  onPanelChange: (panel: PanelId | null) => void;
  badgeCounts: NavBadgeCounts;
}) {
  const isNarrow = useIsMobile();
  const { railItems, moreItems, spacerAfterIndex } =
    partitionNavItems(isNarrow);

  const toggle = (id: PanelId, event?: MouseEvent) => {
    onPanelChange(activePanel === id && !isNarrow ? null : id);
    // Opened from the keyboard (a click event's detail is 0 then): carry focus
    // into the panel, so its controls are one Tab away, not past every rail stop.
    if (activePanel !== id && event?.detail === 0)
      requestAnimationFrame(() => document.getElementById("panel")?.focus());
  };

  // The tab a page sits on: a place's page lights Places, a trip's Trips.
  const lit = tabOf(activePanel);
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
      <nav className={classes.rail} aria-label={t`Pages`}>
        <div className={classes.brand}>
          <BrandMark className={classes.brandMark} />
        </div>
        {items}
      </nav>
    );
  }

  // A drawing tool's sheet peeks over the map, so Map stays lit under it, and
  // pressing it then has nothing to close (the tool's own × asks first).
  const onMap = lit === "map";
  // Unread Inbox rows only, as on Logjam GPS: an invite is also an unread row,
  // so counting Plans too would count it twice. Plans' own badge is on its row.
  const moreCount = badgeCounts.inbox ?? 0;
  return (
    <nav className={classes.tabs} aria-label={t`Pages`}>
      <NavButton
        label={NAV_MAP.label}
        icon={NAV_MAP.icon}
        active={onMap}
        aria-current={onMap ? "page" : undefined}
        count={0}
        onClick={() => {
          if (!onMap) onPanelChange(null);
        }}
      />
      {items}
      <Menu
        label={t`More pages`}
        placement="top-end"
        entries={moreItems.map((item) => ({
          id: item.id,
          label: item.label,
          accessibleLabel: labelWithBadge(
            item.label,
            badgeCounts[item.id] ?? 0,
            item.badgeNoun,
          ),
          icon: item.icon,
          badge: badgeCounts[item.id],
          onSelect: () => toggle(item.id),
        }))}
        trigger={(props) => (
          <NavButton
            {...props}
            label={NAV_MORE.label}
            icon={NAV_MORE.icon}
            active={lit === "more"}
            count={moreCount}
          />
        )}
      />
    </nav>
  );
}

export default NavRail;
