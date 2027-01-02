import type { ReactNode } from "react";
import {
  ScrollView,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from "react-native";

import { useKeyboardHeight } from "./useKeyboardHeight";

/**
 * The scroll of a full-screen form (a sheet's own scroll does this already).
 * Edge to edge, Android no longer resizes the window for the keyboard, so the
 * scroll ends at the keyboard's top itself. Shrinking it, rather than padding
 * its content, is what makes Android bring the focused field into view.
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
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={[styles.root, style, { marginBottom: keyboard }]}
      contentContainerStyle={contentStyle}
    >
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
