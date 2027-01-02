import type { ReactNode } from "react";
import {
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";

import { spacing } from "../theme";
import { useKeyboardHeight } from "./useKeyboardHeight";

/**
 * The scroll of a full-screen form (a sheet's own scroll does this already).
 * Edge to edge, Android no longer resizes the window for the keyboard, so the
 * scroll ends at the keyboard's top itself. Shrinking it, rather than padding
 * its content, is what makes Android bring the focused field into view. Its
 * parent runs to the screen's bottom edge: the keyboard is measured from there.
 */
export function FormScroll({
  children,
  style,
  contentStyle,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const keyboard = useKeyboardHeight();
  return (
    // The caller's background, under the gap the keyboard leaves as it goes.
    <View style={[styles.root, style]}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={[styles.root, { marginBottom: keyboard }]}
        contentContainerStyle={[styles.content, contentStyle]}
      >
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { gap: spacing(2) },
});
