// A place's source rows, as the place edit sheet and the plan place forms edit
// them.
import { deleteSourceLabel, PLACE_FORM, type SourceRow } from "@logjam/shared";

import { useTheme } from "../theme";
import { Button, FormStack, IconButton, SectionHeader, TextField } from "../ui";

export function SourceFields({
  rows,
  error,
  onChange,
  onClearError,
}: {
  rows: SourceRow[];
  /** What is wrong, under the link of the row it is on. */
  error?: { index: number; message: string } | null;
  onChange: (rows: SourceRow[]) => void;
  /** The user touched the row in error, or removed a row. */
  onClearError?: (index?: number) => void;
}) {
  const theme = useTheme();
  const set = (index: number, next: Partial<SourceRow>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <>
      <SectionHeader title={PLACE_FORM.copy.sources} />
      {rows.map((source, index) => (
        // Rows have no identity of their own, and are only ever added at the
        // end or removed, so the index is a stable key within an edit.
        <FormStack key={index}>
          <TextField
            label={PLACE_FORM.copy.sourceLabel}
            value={source.label}
            autoCapitalize="sentences"
            onChangeText={(label) => set(index, { label })}
            accessory={
              <IconButton
                icon="delete"
                accessibilityLabel={deleteSourceLabel(source, index)}
                color={theme.warning}
                onPress={() => {
                  onClearError?.();
                  onChange(rows.filter((_, at) => at !== index));
                }}
              />
            }
          />
          <TextField
            label={PLACE_FORM.copy.sourceLink}
            value={source.url}
            placeholder={PLACE_FORM.copy.sourceLinkPlaceholder}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            error={error?.index === index ? error.message : null}
            onChangeText={(url) => {
              onClearError?.(index);
              set(index, { url });
            }}
          />
        </FormStack>
      ))}
      <Button
        compact
        variant="outlineAccent"
        icon="add"
        label={PLACE_FORM.copy.addSource}
        onPress={() => onChange([...rows, { label: "", url: "" }])}
      />
    </>
  );
}
