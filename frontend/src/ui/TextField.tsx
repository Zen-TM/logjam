import {
  SIGN_IN_COPY,
  PLACE_FORM,
  positionMessage,
  readPosition,
  readsAs,
  type LonLatBox,
} from "@logjam/shared";
import { FieldError } from "./FieldError";
import {
  useId,
  useState,
  type ComponentProps,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import {
  numericFieldError,
  sanitizeDecimalInput,
  type NumericFieldConstraints,
} from "../numberInput";
import { FORM_REQUIRED } from "@logjam/shared";
import classes from "./TextField.module.css";
import { IconButton } from "./Button";
import { Icon } from "./Icon";

type FieldLabelling = {
  label: string;
  hideLabel?: boolean;
  /** A line under the control saying what it means or what it takes. Visible,
   *  and read with the control, where a tooltip would be neither. */
  hint?: string;
  /** A question someone answers: the label is set above its hint, in the text
   *  colour, instead of looking like it. */
  prominentLabel?: boolean;
  /** Draws the hint between the label and the control, not under the
   *  control: a question the hint belongs to before it is answered. */
  hintAbove?: boolean;
  error?: string | null;
  /** Draws "Required" beside the label. The input's own `required` is what
   *  assistive technology reads; the mark is for the eye, and a form where
   *  nearly everything is required (sign-in) leaves it off. */
  requiredMark?: boolean;
  /** Keeps the error line's height when empty, so a submit does not move the form. */
  reserveError?: boolean;
};

/** The anatomy every labelled control shares: label, control, hint, error. */
function Field({
  inputId,
  label,
  hideLabel = false,
  hint,
  prominentLabel,
  hintAbove,
  error,
  requiredMark,
  reserveError,
  className,
  children,
}: FieldLabelling & {
  inputId: string;
  className?: string;
  children: ReactNode;
}) {
  const labelClass = prominentLabel ? classes.labelProminent : classes.label;
  const hintLine = hint && (
    <p id={`${inputId}-hint`} className={classes.hint}>
      {hint}
    </p>
  );
  return (
    <div className={[classes.field, className].filter(Boolean).join(" ")}>
      {requiredMark && !hideLabel ? (
        <div className={classes.labelRow}>
          <label htmlFor={inputId} className={labelClass}>
            {label}
          </label>
          <span className={classes.required} aria-hidden>
            {FORM_REQUIRED}
          </span>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          className={hideLabel ? "visually-hidden" : labelClass}
        >
          {label}
        </label>
      )}
      {hintAbove && hintLine}
      {children}
      {!hintAbove && hintLine}
      <FieldError
        id={`${inputId}-error`}
        message={error ?? null}
        reserve={reserveError}
      />
    </div>
  );
}

/** A question answered by several controls (chips, tick boxes), or any stack
 *  of them that shares a hint and an error: the prompt, the controls, the
 *  hint, then the error, as a text field's. `prominentLabel` and `hintAbove`
 *  are the same options a text field has. The legend names the group.
 *  `named` is for controls that name themselves (a radio group, a lone tick
 *  box): the prompt is then drawn for the eye only, so a screen reader does
 *  not hear it twice. Its controls describe themselves, so with a hint or an
 *  error they are a function that takes the ids to do it with (the compiler
 *  refuses plain elements there); without either they may be plain elements.
 *  A named group may have no prompt. */
export function FieldGroup({
  label,
  hint,
  error,
  prominentLabel,
  hintAbove,
  named = false,
  children,
}: {
  prominentLabel?: boolean;
  hintAbove?: boolean;
} & (
  | {
      label: string;
      named?: false;
      hint?: string;
      error?: string | null;
      children: ReactNode;
    }
  | {
      label?: string;
      named: true;
      hint?: string;
      error?: string | null;
      children: (describedBy: string | undefined) => ReactNode;
    }
  | {
      label?: string;
      named: true;
      hint?: undefined;
      error?: null;
      children: ReactNode;
    }
)) {
  const id = useId();
  const described = describedBy(id, hint, error);
  const Root = named ? "div" : "fieldset";
  const Prompt = named ? "span" : "legend";
  const hintLine = hint && (
    <p id={`${id}-hint`} className={classes.hint}>
      {hint}
    </p>
  );
  return (
    <Root
      className={classes.group}
      aria-describedby={named ? undefined : described}
    >
      {label && (
        <Prompt
          className={prominentLabel ? classes.labelProminent : classes.label}
          aria-hidden={named || undefined}
        >
          {label}
        </Prompt>
      )}
      {hintAbove && hintLine}
      <div className={classes.controls}>
        {typeof children === "function" ? children(described) : children}
      </div>
      {!hintAbove && hintLine}
      <FieldError id={`${id}-error`} message={error ?? null} />
    </Root>
  );
}

/** A control that sits beside text fields in a row (Select on map). Shaped like
 *  a field, with an unseen label above it, so it lines up with the inputs
 *  whatever the hint or error under them does. Rows using it align to the
 *  top. */
export function FieldBeside({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={[classes.field, classes.beside, className]
        .filter(Boolean)
        .join(" ")}
    >
      <span className={classes.label} aria-hidden>
        {"\u00a0"}
      </span>
      {children}
    </div>
  );
}

const describedBy = (inputId: string, hint?: string, error?: string | null) =>
  [hint && `${inputId}-hint`, error && `${inputId}-error`]
    .filter(Boolean)
    .join(" ") || undefined;

/** A labelled input with its validation message under it. The label is
 *  visible (a placeholder is not a label), and the error is tied to the input
 *  so it is read when the field is focused. `hideLabel` is only for a field
 *  whose meaning the control right above it already shows (the number after
 *  Under / Over / Exactly); the label is still its accessible name. A date is
 *  `type="date"`: the native picker follows the page's dark `color-scheme`. */
export function TextField({
  label,
  hideLabel,
  hint,
  prominentLabel,
  hintAbove,
  error,
  requiredMark,
  reserveError,
  id,
  className,
  ref,
  accessory,
  ...inputProps
}: InputHTMLAttributes<HTMLInputElement> &
  FieldLabelling & {
    ref?: Ref<HTMLInputElement>;
    /** One `IconButton`, drawn inside the input at its end. */
    accessory?: ReactNode;
  }) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const input = (
    <input
      ref={ref}
      id={inputId}
      className={classes.input}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(inputId, hint, error)}
      {...inputProps}
    />
  );
  return (
    <Field
      inputId={inputId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      prominentLabel={prominentLabel}
      hintAbove={hintAbove}
      error={error}
      requiredMark={requiredMark}
      reserveError={reserveError}
      className={className}
    >
      {accessory ? (
        <div className={classes.inputBox}>
          {input}
          {accessory}
        </div>
      ) : (
        input
      )}
    </Field>
  );
}

/** A password, hidden until its button is pressed. */
export function PasswordField(
  props: Omit<ComponentProps<typeof TextField>, "type" | "accessory">,
) {
  const [shown, setShown] = useState(false);
  return (
    <TextField
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      {...props}
      type={shown ? "text" : "password"}
      accessory={
        <IconButton
          icon={shown ? "hide" : "show"}
          label={shown ? SIGN_IN_COPY.hidePassword : SIGN_IN_COPY.showPassword}
          onClick={() => setShown(!shown)}
        />
      }
    />
  );
}

/**
 * A number typed as text: no spin buttons, and every keystroke passes through
 * `sanitizeDecimalInput`, so letters never land. An integer field keeps the
 * decimal point, so "5.5" is reported ("Whole numbers only") rather than
 * silently becoming 55. The error shows once the field has been left, or at
 * once while `showError` is set (a Save attempt lights every bad field).
 *
 * The caller blocks its save with the same `numericFieldError` and the same
 * constraints; validity is never hidden in this component. `""` is unset, and
 * whether unset is allowed is the caller's decision.
 */
export function NumberField({
  value,
  onChange,
  constraints,
  showError = false,
  emptyError,
  invalidError,
  explain,
  leftError = null,
  onBlur,
  ...fieldProps
}: Omit<
  ComponentProps<typeof TextField>,
  "value" | "onChange" | "type" | "inputMode" | "error"
> & {
  value: string;
  onChange: (next: string) => void;
  constraints: NumericFieldConstraints;
  showError?: boolean;
  /** What an empty field says on a Save attempt (`showError`), never on blur:
   *  tapping "Select on map" with the field focused must not flash it. */
  emptyError?: string;
  /** Replaces the range or format message (the caller's words, one voice for
   *  both clients). */
  invalidError?: string;
  /** The words for a value that is not one, in place of `numericFieldError`'s
   *  (an empty box can be refused too). One rule shared with the other client. */
  explain?: (raw: string) => string | null;
  /** Why the last value left in the box was refused, kept after it is put back. */
  leftError?: string | null;
}) {
  const [touched, setTouched] = useState(false);
  // A caller's `explain` owns the whole message (an empty box can be refused
  // too, shown at once); otherwise the range error waits for blur or Save.
  const rangeError = numericFieldError(value, constraints);
  const error =
    (explain
      ? explain(value)
      : value.trim() === ""
        ? showError
          ? (emptyError ?? null)
          : null
        : touched || showError
          ? rangeError && (invalidError ?? rangeError)
          : null) ?? leftError;
  return (
    <TextField
      {...fieldProps}
      type="text"
      inputMode={constraints.integer ? "numeric" : "decimal"}
      value={value}
      onChange={(event) => onChange(sanitizeDecimalInput(event.target.value))}
      onBlur={(event) => {
        setTouched(true);
        onBlur?.(event);
      }}
      error={error}
    />
  );
}

/**
 * A place's Position: one text that reads what the map's search box reads
 * (`readPosition`), so it takes the full keyboard, not NumberField's decimal
 * one. Under it, the example; while the text reads as something other than
 * what was typed, how it reads instead. The error waits for the field to be
 * left or a Save attempt (`showError`), and an empty field is faulted only on
 * a Save, so tapping "Select on map" with the field focused flashes nothing.
 * The caller reads the same text with `readPosition` to save.
 */
export function PositionField({
  value,
  onChange,
  reference,
  showError = false,
  hint,
  ...fieldProps
}: Omit<
  ComponentProps<typeof TextField>,
  "label" | "value" | "onChange" | "type" | "error" | "hint"
> & {
  value: string;
  onChange: (next: string) => void;
  /** Where a short grid reference reads: the point the form opened with, else
   *  the map it came from. */
  reference: LonLatBox | null;
  showError?: boolean;
  /** Replaces the example: what someone else changed it to, in a shared form. */
  hint?: string;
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
      {...fieldProps}
      label={PLACE_FORM.copy.position}
      type="text"
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={(event) => {
        setTouched(true);
        fieldProps.onBlur?.(event);
      }}
      hint={hint ?? (reads ? readsAs(reads) : PLACE_FORM.copy.positionHint)}
      error={error}
    />
  );
}

/**
 * A number that is ALREADY IN FORCE while it is being typed: a topo's contour
 * width, a hillshade angle, a slope band's boundary. The value in the model is
 * a number rather than a string, and this holds the typing.
 *
 * Every valid keystroke commits, so the map (or the band below) follows the
 * digit as it lands; a half-typed "1.", an empty box or an out-of-range number
 * stays here and is reported under the field rather than reaching a live
 * renderer or the server's range check. Leaving the field puts back the value
 * in force. A value changed elsewhere — a template applied, a neighbouring
 * boundary pushed — replaces the draft, unless the draft already MEANS that
 * number, so "45." is not rewritten under the cursor.
 *
 * Used for the style sheet's widths, the hillshade angles and the slope
 * boundaries.
 */
export function LiveNumberField({
  value,
  onCommit,
  constraints,
  explain,
  ...fieldProps
}: Omit<
  ComponentProps<typeof NumberField>,
  "value" | "onChange" | "leftError"
> & {
  value: number;
  onCommit: (next: number) => void;
  constraints: NumericFieldConstraints;
}) {
  const [draft, setDraft] = useState(() => String(value));
  // Why a value was refused: put back on leaving, so it is told rather than
  // snapped, and gone at the next keystroke.
  const [refused, setRefused] = useState<string | null>(null);
  // A new value from outside replaces the draft, during render, unless the
  // draft already reads as it ("45." for 45). Object.is, as effect deps
  // compare: NaN equals itself here.
  const [shownValue, setShownValue] = useState(value);
  if (!Object.is(value, shownValue)) {
    setShownValue(value);
    setDraft((current) =>
      current.trim() !== "" && Number(current) === value
        ? current
        : String(value),
    );
  }

  return (
    <NumberField
      {...fieldProps}
      value={draft}
      constraints={constraints}
      explain={explain}
      leftError={refused}
      onChange={(next) => {
        setDraft(next);
        setRefused(null);
        if (next.trim() !== "" && numericFieldError(next, constraints) === null)
          onCommit(Number(next));
      }}
      // Whatever is left that never committed (empty, "-", out of range) is
      // not a value: the field goes back to what is drawn, saying why.
      onBlur={() => {
        setRefused(
          (explain ? explain(draft) : numericFieldError(draft, constraints)) ??
            null,
        );
        setDraft(String(value));
      }}
    />
  );
}

/** Several lines of text (notes). It rests at `minRows`, grows with what is
 *  typed and stops at `maxRows`, where it scrolls: a fixed height would nest a
 *  scrollbar inside the dialog's own. */
export function TextArea({
  label,
  hideLabel,
  hint,
  prominentLabel,
  hintAbove,
  error,
  requiredMark,
  reserveError,
  id,
  className,
  minRows = 4,
  maxRows = 12,
  style,
  ref,
  ...textareaProps
}: TextareaHTMLAttributes<HTMLTextAreaElement> &
  FieldLabelling & {
    minRows?: number;
    maxRows?: number;
    ref?: Ref<HTMLTextAreaElement>;
  }) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <Field
      inputId={inputId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      prominentLabel={prominentLabel}
      hintAbove={hintAbove}
      error={error}
      requiredMark={requiredMark}
      reserveError={reserveError}
      className={className}
    >
      <textarea
        ref={ref}
        id={inputId}
        rows={minRows}
        className={`${classes.input} ${classes.textarea}`}
        style={
          {
            ...style,
            "--min-rows": minRows,
            "--max-rows": maxRows,
          } as CSSProperties
        }
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(inputId, hint, error)}
        {...textareaProps}
      />
    </Field>
  );
}

/** A native `<select>` in the field's clothes. Native, so the platform's own
 *  list, keyboard and type-to-find come free. The options are the caller's
 *  `<option>` children. */
export function Select({
  label,
  hideLabel,
  hint,
  prominentLabel,
  hintAbove,
  error,
  requiredMark,
  reserveError,
  id,
  className,
  ref,
  children,
  ...selectProps
}: SelectHTMLAttributes<HTMLSelectElement> &
  FieldLabelling & { ref?: Ref<HTMLSelectElement> }) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <Field
      inputId={inputId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      prominentLabel={prominentLabel}
      hintAbove={hintAbove}
      error={error}
      requiredMark={requiredMark}
      reserveError={reserveError}
      className={className}
    >
      <div className={classes.selectBox}>
        <select
          ref={ref}
          id={inputId}
          className={`${classes.input} ${classes.select}`}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(inputId, hint, error)}
          {...selectProps}
        >
          {children}
        </select>
        <Icon
          idea="expand"
          size={16}
          aria-hidden
          className={classes.selectGlyph}
        />
      </div>
    </Field>
  );
}

/** A search box: a pill with the glyph inside. `label` is its accessible name
 *  and, unless one is given, its placeholder. */
export function SearchField({
  label,
  className,
  placeholder,
  ref,
  ...inputProps
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label: string;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <div className={[classes.search, className].filter(Boolean).join(" ")}>
      <Icon
        idea="search"
        size={14}
        aria-hidden
        className={classes.searchGlyph}
      />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label}
        className={classes.searchInput}
        {...inputProps}
      />
    </div>
  );
}
