// More, on a phone: the hub of the pages that are not tabs, as Logjam GPS's
// More tab (mobile/src/screens/MoreScreen.tsx). The rows are `NAV`'s, in its
// order; this only says what each one shows.
import {
  labelWithBadge,
  NAV_MORE,
  todayDateKey,
  tripPlansMoreSubtitle,
  type TripPlanSummary,
} from "@logjam/shared";
import { Hero, Icon, IconTile, Row, RowList } from "../../../ui";
import { partitionNavItems, type NavBadgeCounts } from "../navItems";
import type { PanelId } from "../panels";
import classes from "./ListPage.module.css";

function MorePanel({
  badgeCounts,
  plans,
  onOpen,
}: {
  badgeCounts: NavBadgeCounts;
  /** The last plans list, null until it has loaded. */
  plans: readonly TripPlanSummary[] | null;
  onOpen: (panel: PanelId) => void;
}) {
  return (
    <div className={classes.root}>
      <Hero title={NAV_MORE.label} />
      <div className={classes.list}>
        <RowList>
          {partitionNavItems(true).moreItems.map((item) => {
            const badge = badgeCounts[item.id] ?? 0;
            return (
              <Row
                key={item.id}
                leading={
                  <IconTile icon={item.icon} hue="var(--color-accent)" />
                }
                title={item.label}
                subtitle={
                  item.id === "plans" && plans
                    ? tripPlansMoreSubtitle(plans, todayDateKey())
                    : undefined
                }
                // The count is drawn aria-hidden, so it joins the row's name.
                accessibleLabel={labelWithBadge(
                  item.label,
                  badge,
                  item.badgeNoun,
                )}
                badge={badge}
                trailing={<Icon idea="disclosure" size={18} aria-hidden />}
                onOpen={() => onOpen(item.id)}
              />
            );
          })}
        </RowList>
      </div>
    </div>
  );
}

export default MorePanel;
