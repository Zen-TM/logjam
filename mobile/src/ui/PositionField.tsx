import { useState } from "react";
import {
  PLACE_FORM,
  positionMessage,
  readPosition,
  readsAs,
  type LonLatBox,
} from "@logjam/shared";

import { TextField } from "./TextField";

/**
 * A place's Position: one text that reads what the map's search box reads
 * (`readPosition`), so it takes the full keyboard, not a numeric one. Under it,
 * the example; while the text reads as something other than what was typed,
 * how it reads instead. The error waits for the field to be left or a Save
 * attempt (`showError`), and an empty field is faulted only on a Save, so
 * tapping "Select on map" with the field focused flashes nothing. The caller
 * reads the same text with `readPosition` to save.
 */
export function PositionField({
  value,
  onChangeText,
  reference,
  showError = false,
  hint,
  requiredMark,
  reserveError,
}: {
  value: string;
  onChangeText: (text: string) => void;
  /** Where a short grid reference reads: the point the form opened with, else
   *  the map it came from. */
  reference: LonLatBox | null;
  showError?: boolean;
  /** Replaces the example: what someone else changed it to, in a shared form. */
  hint?: string;
  requiredMark?: boolean;
  reserveError?: boolean;
}) {
  const [touched, setTouched] = useState(false);
  const read = readPosition(value, reference);
  const error =
    "error" in read && (showError || (touched && read.error !== "empty"))
      ? positionMessage(read.error)
      : null;
  const reads = "error" in read ? null : read.readsAs;
  return (
    <TextField
      label={PLACE_FORM.copy.position}
      value={value}
      onChangeText={onChangeText}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      hint={hint ?? (reads ? readsAs(reads) : PLACE_FORM.copy.positionHint)}
      error={error}
      requiredMark={requiredMark}
      reserveError={reserveError}
      onBlur={() => setTouched(true)}
    />
  );
}
