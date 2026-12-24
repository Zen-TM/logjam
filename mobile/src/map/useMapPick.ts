// A form's trip to the full-screen point picker (`PickPointScreen`) and back.
// The form is a sheet, a Modal that would cover the map, so it hides while the
// picker is up. It stays mounted, so what was typed survives.
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";

import { takePickedPoint, type PickedPoint } from "./pickedPoint";

/**
 * Open the picker on `from`, the point the form holds, leaving `hidePlaceId`'s
 * own pin off it. The navigator's to supply.
 */
export type OpenPointPicker = (
  from: PickedPoint | null,
  hidePlaceId?: string,
) => void;

export function useMapPick(onPicked: (point: PickedPoint) => void) {
  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  const latest = useRef(onPicked);
  useEffect(() => {
    latest.current = onPicked;
  });
  useFocusEffect(
    useCallback(() => {
      if (!awayRef.current) return;
      awayRef.current = false;
      setAway(false);
      // A cancelled pick answers nothing, and the form comes back as it was.
      const point = takePickedPoint();
      if (point) latest.current(point);
    }, []),
  );
  const leave = useCallback((open: () => void) => {
    awayRef.current = true;
    setAway(true);
    open();
  }, []);
  return { away, leave };
}
