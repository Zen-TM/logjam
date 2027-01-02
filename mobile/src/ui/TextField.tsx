import { SIGN_IN_COPY } from "@logjam/shared";
import { useState } from "react";
import {
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";

import {
  controlSize,
  radius,
  spacing,
  makeStyles,
  placeholderColor,
  useTheme,
} from "../theme";
import { Field } from "./Field";
import { IconButton } from "./IconButton";

type TextFieldProps = {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  /** This field's validation message (shared/DESIGN.md §11, "Form errors"): drawn
   *  under the input, which takes a warning border. Null renders nothing. */
  error?: string | null;
  /** One plain sentence under the input saying what it means or takes. */
  hint?: string;
  /** The label of a question someone answers (`Field`'s `prominentLabel`). */
  prominentLabel?: boolean;
  /** The hint sits between the label and the input (`Field`'s `hintAbove`). */
  hintAbove?: boolean;
  /** Marks the field "Required" beside its label. */
  requiredMark?: boolean;
  /** Keeps the error line's height when it is empty, so a submit that lights
   *  the errors does not move the form. */
  reserveError?: boolean;
  /**
   * Handle on the underlying input. `autoFocus` is unreliable for a field that
   * mounts inside an animating modal — the window isn't focusable yet, so the
   * keyboard never comes up. Callers in that situation keep a ref and call
   * `.focus()` once the animation has settled.
   */
  inputRef?: React.Ref<TextInputInstance>;
  /** Drawn beside the input box, centred on IT rather than on the label above
   *  — e.g. a remove button. */
  accessory?: React.ReactNode;
  /** Draws the accessory, one `IconButton`, inside the input at its end. */
  accessoryInside?: boolean;
} & Pick<
  TextInputProps,
  | "secureTextEntry"
  | "autoCapitalize"
  // A search field wants it off — autocorrect on a username is a wrong guess
  // the user then has to undo.
  | "autoCorrect"
  | "autoComplete"
  | "keyboardType"
  | "placeholder"
  | "textContentType"
  | "autoFocus"
  | "onSubmitEditing"
  | "onBlur"
  | "returnKeyType"
  | "multiline"
  | "editable"
  | "maxLength"
>;

export function TextField({
  label,
  value,
  onChangeText,
  error,
  hint,
  prominentLabel,
  hintAbove,
  requiredMark,
  reserveError,
  multiline,
  inputRef,
  accessory,
  accessoryInside,
  onBlur,
  ...inputProps
}: TextFieldProps) {
  const theme = useTheme();
  const styles = useStyles();

  // `editable={false}` is a DISABLED field, not a live one that silently
  // ignores taps — same convention as `Row`'s and `IconButton`'s `disabled`
  // (dim, don't hide; `Field` dims). Undeclared `editable` (the common case)
  // stays full opacity.
  const disabled = inputProps.editable === false;
  // The edge is `lineStrong` at rest and the accent while the field has the
  // keyboard, as on Logjam Web: the field's own well (`field`) is what says
  // "type here".
  const [focused, setFocused] = useState(false);
  const input = (
    <TextInput
      ref={inputRef}
      style={[
        styles.input,
        multiline && styles.multiline,
        focused && styles.inputFocused,
        error ? styles.inputError : null,
        accessory != null && styles.grow,
        accessory != null && accessoryInside && styles.roomInside,
      ]}
      value={value}
      onChangeText={onChangeText}
      placeholderTextColor={placeholderColor(theme)}
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      multiline={multiline}
      {...inputProps}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
    />
  );
  return (
    <Field
      label={label}
      hint={hint}
      prominentLabel={prominentLabel}
      hintAbove={hintAbove}
      error={error}
      requiredMark={requiredMark}
      reserveError={reserveError}
      disabled={disabled}
    >
      {accessory != null ? (
        <View style={styles.inputRow}>
          {input}
          {accessoryInside ? (
            <View style={styles.inside}>{accessory}</View>
          ) : (
            accessory
          )}
        </View>
      ) : (
        input
      )}
    </Field>
  );
}

/** A password, hidden until its button is pressed. */
export function PasswordField(
  props: Omit<
    TextFieldProps,
    | "secureTextEntry"
    | "accessory"
    | "accessoryInside"
    | "autoCapitalize"
    | "autoCorrect"
    | "keyboardType"
    | "multiline"
  >,
) {
  const [shown, setShown] = useState(false);
  return (
    <TextField
      {...props}
      secureTextEntry={!shown}
      autoCapitalize="none"
      autoCorrect={false}
      // Not `keyboardType="visible-password"` while shown: React Native's
      // `secureTextEntry` clears its flags, and Android is left with an input
      // type that is no text at all. This one is text with suggestions off.
      accessoryInside
      accessory={
        <IconButton
          icon={shown ? "hide" : "show"}
          accessibilityLabel={
            shown ? SIGN_IN_COPY.hidePassword : SIGN_IN_COPY.showPassword
          }
          onPress={() => setShown(!shown)}
        />
      }
    />
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  input: {
    borderWidth: 1,
    borderColor: theme.lineStrong,
    backgroundColor: theme.field,
    borderRadius: radius.md,
    paddingVertical: spacing(1.5),
    paddingHorizontal: spacing(1.5),
    ...textRole.body,
    color: theme.text,
  },
  inputRow: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  grow: { flex: 1 },
  roomInside: { paddingRight: controlSize.md + spacing(0.5) },
  inside: {
    position: "absolute",
    right: spacing(0.5),
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  multiline: { minHeight: 96, textAlignVertical: "top" },
  inputFocused: { borderColor: theme.accent },
  // Findable while scrolling a long form, not only once the line under it is read.
  inputError: { borderColor: theme.warning },
}));
