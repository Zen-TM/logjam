import { useEffect, useState } from "react";
import { Dimensions, Keyboard } from "react-native";

/**
 * How much of the screen the keyboard covers, 0 while it is down, for a modal
 * whose window runs under the translucent navigation bar. `height` leaves
 * that bar out, so the lift that clears the keyboard is its top edge against
 * the whole screen.
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (event) =>
      setHeight(
        Math.max(
          event.endCoordinates.height,
          Dimensions.get("screen").height - event.endCoordinates.screenY,
        ),
      ),
    );
    const hidden = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}
