// One place's Routes section: its routes and "Add a way". The place page and the edit dialog both render this, so a way is added
// the same way from either.
import {
  ADD_WAY,
  PLACE_PAGE,
  formatDistanceM,
  placeSectionTitle,
  routeLengthM,
  t,
} from "@logjam/shared";
import { messageFromError } from "../../../errors/messageFromError";
import { updateRoute, type TPlace, type TRoute } from "../../../placeUtils";
import { Button, IconButton, IconTile, Row, SectionHeader } from "../../../ui";
import { useToast } from "../../feedback/ToastProvider";
import { boundsOfPoints } from "./waysModel";
import classes from "./PlaceDetailPanel.module.css";

export default function PlaceRouteSection({
  place,
  owned,
  shared,
  routes,
  onFocusBounds,
  onOpenRoute,
  onRoutesChanged,
  onAddWay,
  addBlockedReason,
  leaveBlockedReason,
}: {
  place: Pick<TPlace, "id" | "name">;
  owned: boolean;
  shared: boolean;
  /** Every drawn route the user can see; some may be on this place. */
  routes: TRoute[];
  /** Absent where there is no map to show it on: the row is not pressable. */
  onFocusBounds?: (bounds: [number, number, number, number]) => void;
  onOpenRoute: (route: TRoute) => void;
  onRoutesChanged: () => void;
  /** Open the Add a way dialog, which its owner draws: a modal is not nested. */
  onAddWay: () => void;
  /** Why a way can't be added just now: the button stays, saying so. */
  addBlockedReason?: string;
  /** Why Open way cannot take the user away from where this is shown just
   *  now: it replaces the page, and a form over it goes too. */
  leaveBlockedReason?: string;
}) {
  const toast = useToast();
  const drawn = routes.filter((route) => route.placeId === place.id);
  const filled = drawn.length > 0;

  return (
    <section className={classes.section}>
      <SectionHeader
        title={placeSectionTitle("route", PLACE_PAGE.copy.route, {
          owned,
          shared,
          filled,
        })}
      />
      {drawn.map((route) => (
        <Row
          key={route.id}
          leading={<IconTile icon="route" hue="var(--hue-route)" />}
          title={route.name}
          subtitle={t`Drawn route · ${formatDistanceM(routeLengthM(route.points))}`}
          onOpen={
            onFocusBounds &&
            (() => {
              const bounds = boundsOfPoints(route.points);
              if (bounds) onFocusBounds(bounds);
            })
          }
          trailing={
            <>
              <IconButton
                icon="forward"
                label={t`Open way`}
                onClick={() => onOpenRoute(route)}
                {...(leaveBlockedReason
                  ? { disabled: true, disabledReason: leaveBlockedReason }
                  : { disabled: false })}
              />
              {owned && (
                <IconButton
                  icon="unlink"
                  label={t`Unlink from this place`}
                  onClick={() => {
                    updateRoute(route.id, { placeId: null })
                      .then(() => {
                        onRoutesChanged();
                        toast.done(t`Route unlinked.`);
                      })
                      .catch((err: unknown) =>
                        toast.error(
                          messageFromError(err, t`Couldn't unlink that route.`),
                        ),
                      );
                  }}
                />
              )}
            </>
          }
        />
      ))}
      {!filled && <p className={classes.muted}>{PLACE_PAGE.copy.routeEmpty}</p>}
      {owned && (
        <div>
          <Button
            compact
            icon="add"
            onClick={onAddWay}
            {...(addBlockedReason
              ? { disabled: true, disabledReason: addBlockedReason }
              : { disabled: false })}
          >
            {ADD_WAY.copy.title}
          </Button>
        </div>
      )}
    </section>
  );
}
