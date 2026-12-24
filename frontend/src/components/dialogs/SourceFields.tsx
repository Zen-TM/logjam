// A place's source rows, as the place form and the plan place forms edit them.
import { deleteSourceLabel, PLACE_FORM, type SourceRow } from "@logjam/shared";
import { Button, IconButton, SectionHeader, TextField } from "../../ui";
import classes from "./PlaceDialog.module.css";

export default function SourceFields({
  rows,
  problem,
  hint,
  onChange,
  onClearError,
}: {
  rows: SourceRow[];
  /** What is wrong, under the link of the row it is on. */
  problem?: { index: number; message: string } | null;
  /** Said under the rows: what the plan now says. */
  hint?: string;
  onChange: (rows: SourceRow[]) => void;
  /** The user touched the row in error, or removed a row. */
  onClearError?: (index?: number) => void;
}) {
  const set = (index: number, next: Partial<SourceRow>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <section className={classes.section}>
      <SectionHeader title={PLACE_FORM.copy.sources} />
      {rows.map((source, index) => (
        <div key={index} className={classes.source}>
          <TextField
            label={PLACE_FORM.copy.sourceLabel}
            className={classes.grow}
            value={source.label}
            onChange={(event) => set(index, { label: event.target.value })}
          />
          <TextField
            label={PLACE_FORM.copy.sourceLink}
            className={classes.grow}
            value={source.url}
            placeholder={PLACE_FORM.copy.sourceLinkPlaceholder}
            error={problem?.index === index ? problem.message : null}
            onChange={(event) => {
              onClearError?.(index);
              set(index, { url: event.target.value });
            }}
          />
          <IconButton
            icon="delete"
            label={deleteSourceLabel(source, index)}
            tone="danger"
            onClick={() => {
              onClearError?.();
              onChange(rows.filter((_, other) => other !== index));
            }}
          />
        </div>
      ))}
      {hint && <p className={classes.muted}>{hint}</p>}
      <Button
        compact
        icon="add"
        className={classes.addAttribute}
        onClick={() => onChange([...rows, { label: "", url: "" }])}
      >
        {PLACE_FORM.copy.addSource}
      </Button>
    </section>
  );
}
