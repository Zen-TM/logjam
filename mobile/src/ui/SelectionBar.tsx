// The contextual bar a multi-select swaps into the rail's ChipRail slot.
// Cancel / count / select-all / destroy, fixed to CHIP_RAIL_HEIGHT so the
// rail's height cannot differ between the two states and the list below does
// not jump.
import { Text, View } from "react-native";

import { spacing, makeStyles, useTheme } from "../theme";
import { IconButton } from "./IconButton";
import { CHIP_RAIL_HEIGHT } from "./ChipRail";
import { t } from "@logjam/shared";

export function SelectionBar({
  countLabel,
  showSelectAll,
  extra,
  onClear,
  onSelectAll,
  onDelete,
  deleteIcon = "delete",
  deleteLabel = t`Delete the selected items`,
  deleteDisabledReason,
  destructive = true,
  heldReason,
}: {
  /** The words between the close and the buttons — "3 places selected". */
  countLabel: string;
  /** Hidden once everything selectable is picked (nothing left to add). */
  showSelectAll: boolean;
  /**
   * One more group verb, sitting between select-all and delete — an
   * `IconButton`, sized like the two it stands among: the inbox's read/unread
   * toggle, bulk share on Places and Saved, a plan's Accept. The bar stays a
   * fixed set of slots rather than an arbitrary toolbar: DESIGN.md admits
   * only verbs that are BETTER in bulk than one at a time, and a bar that grows
   * a row per screen is how that rule stops being checkable.
   *
   * Sharing clears that bar and then some — picking 23 rows and sharing them in
   * one gesture is the whole point, and doing it one sheet at a time is what
   * the feature replaces. Logs deliberately has none: a trip log is not
   * shareable by any mechanism.
   */
  extra?: React.ReactNode;
  onClear: () => void;
  onSelectAll: () => void;
  /**
   * The bar's ONE destructive slot. Delete on every list of things the user
   * owns — hence the defaults — but the slot is the shape of the action, not
   * the word: the per-friend sharing screen puts "unshare these" and "remove my
   * access" here, which are destructive in the same way (irreversible from this
   * screen) and destructive of something else entirely (a grant, not a record).
   * Naming it delete there would promise to destroy the place. Absent when
   * the caller may destroy nothing selected (someone else's things in a plan).
   */
  onDelete?: () => void;
  /** Glyph for that slot: `delete` unless the verb is not deletion. */
  deleteIcon?: React.ComponentProps<typeof IconButton>["icon"];
  /** Screen-reader label for it — REQUIRED to change with the icon. */
  deleteLabel?: string;
  /** Not now (offline): dimmed, and pressing it says why. */
  deleteDisabledReason?: string;
  /** False when the slot only gives up access (leaving), which never wears
   *  the warning tone (shared/DESIGN.md §9). */
  destructive?: boolean;
  /** Why the selection can't change just now (a run is working through it). */
  heldReason?: string;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const held = {
    disabled: heldReason != null,
    disabledReason: heldReason ?? "",
  };

  return (
    <View style={styles.bar}>
      <IconButton
        icon="close"
        accessibilityLabel={t`Clear selection`}
        {...held}
        onPress={onClear}
      />
      <Text style={styles.count} numberOfLines={1}>
        {countLabel}
      </Text>
      {showSelectAll ? (
        <IconButton
          icon="selectAll"
          accessibilityLabel={t`Select everything in this list`}
          {...held}
          onPress={onSelectAll}
        />
      ) : null}
      {extra}
      {onDelete ? (
        <IconButton
          icon={deleteIcon}
          accessibilityLabel={deleteLabel}
          // The glyph carries the intent; a tinted disc read as already pressed.
          color={destructive ? theme.warning : theme.accent}
          disabled={deleteDisabledReason != null}
          disabledReason={deleteDisabledReason ?? ""}
          onPress={onDelete}
        />
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  bar: {
    height: CHIP_RAIL_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(0.5),
    paddingLeft: spacing(0.5),
    paddingRight: spacing(1.5),
  },
  count: { ...textRole.control, flex: 1, color: theme.text },
}));
