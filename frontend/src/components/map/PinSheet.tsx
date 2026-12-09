import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import { t } from "@logjam/shared";
import { IconButton, IconTile, Popover, Row, type MenuEntry } from "../../ui";
import { isPanelNudge, useKeepPointClear } from "./useKeepPointClear";
import classes from "./PinSheet.module.css";

/**
 * What a phone's press on a pin or a line opens: the thing's verbs in a docked
 * panel, titled with its name, Open first. Logjam GPS's Place, Route, Track and
 * Import options sheets are the same panel, and which verbs there are comes
 * from the same declarations the lists' rows read (`placeVerbEntries`,
 * `wayVerbEntries`). Every verb closes the panel; the caller's `run` says what
 * it does. `at` is the pin, or the spot pressed on a line: the map eases up
 * when the panel would cover it (`useKeepPointClear`).
 *
 * Mounted only on a phone: on a desktop a press opens the page beside the map.
 */
export default function PinSheet({
  map,
  at,
  title,
  entries,
  onClose,
}: {
  map: maplibregl.Map;
  at: [number, number];
  title: string;
  /** A function so the caller's render never calls the verbs' runners. */
  entries: () => MenuEntry[];
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  useKeepPointClear(map, at, panelRef, true);
  // Moving the map is looking away from what was pressed, bar the panel's own
  // nudge. The press that closes it reaches a pin or line under it still.
  useEffect(() => {
    const lookAway = (e: object) => {
      if (!isPanelNudge(e)) onClose();
    };
    map.on("movestart", lookAway);
    return () => void map.off("movestart", lookAway);
  }, [map, onClose]);
  const dismiss = () => {
    onClose();
    map.getCanvas().focus();
  };
  return (
    <Popover
      open
      onClose={dismiss}
      anchorRef={anchorRef}
      label={title}
      docked
      panelRef={panelRef}
      fit
      dismissOnOutsidePress
      suppressAskWithin={map.getContainer()}
      closeButton={false}
    >
      <div className={classes.body}>
        <div className={classes.header}>
          <span className={classes.title}>{title}</span>
          <IconButton icon="close" label={t`Close`} onClick={dismiss} />
        </div>
        <div className={classes.verbs}>
          {entries().map((entry) =>
            "separator" in entry ? (
              <hr key={entry.id} className={classes.rule} />
            ) : (
              <Row
                key={entry.id}
                title={entry.label}
                leading={
                  entry.icon ? (
                    <IconTile
                      icon={entry.icon}
                      hue={
                        entry.danger
                          ? "var(--color-warning)"
                          : "var(--color-accent)"
                      }
                    />
                  ) : undefined
                }
                data-verb={entry.id}
                // Offered but not runnable here, and why (the Sharpen verb
                // outside a sharpening region): as in the lists' menus.
                {...(entry.disabledReason
                  ? {
                      disabled: true,
                      subtitle: entry.disabledReason,
                      disabledReason: entry.accessibleLabel,
                    }
                  : {})}
                onOpen={() => {
                  onClose();
                  entry.onSelect();
                }}
              />
            ),
          )}
        </div>
      </div>
    </Popover>
  );
}
