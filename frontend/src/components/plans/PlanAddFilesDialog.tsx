// Add photos or PDFs to a plan: who will see them and what a plan takes, said
// before anything is picked, then one upload each, in the order picked. The
// dialog closes once every file is in; one that isn't is named here with why.
import { useRef, useState } from "react";
import {
  attachSummary,
  mediaCategory,
  PLAN_DOCUMENT_MIME_TYPES,
  PLAN_DOCUMENTS,
  planAddVerbLabel,
  planDocumentProblem,
  planDocumentType,
  UnreadablePhotoError,
  type MediaCategory,
  t,
} from "@logjam/shared";
import { Button, Dialog, ErrorBanner } from "../../ui";
import { useToast } from "../feedback/ToastProvider";
import { messageFromError } from "../../errors/messageFromError";
import { uploadPlanFile } from "../../plansApi";
import classes from "./plans.module.css";

export default function PlanAddFilesDialog({
  planId,
  onAdded,
  onClose,
}: {
  planId: string;
  /** Something went in: the plan and the caller's storage moved. */
  onAdded: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function add(files: File[]) {
    setBusy(true);
    setErrors([]);
    const added: (MediaCategory | null)[] = [];
    const failed: string[] = [];
    for (const file of files) {
      const mediaType = planDocumentType(file.name, file.type);
      const problem = planDocumentProblem(mediaType, file.size);
      if (problem || !mediaType) {
        failed.push(t`${file.name}: ${problem ?? PLAN_DOCUMENTS.wrongType}`);
        continue;
      }
      try {
        await uploadPlanFile(planId, { file, mediaType });
        added.push(mediaCategory(mediaType));
      } catch (err) {
        console.error(err);
        const why =
          err instanceof UnreadablePhotoError
            ? PLAN_DOCUMENTS.unreadablePhoto
            : messageFromError(err, PLAN_DOCUMENTS.addFailed);
        failed.push(t`${file.name}: ${why}`);
      }
    }
    setBusy(false);
    setErrors(failed);
    const summary = attachSummary(added, failed.length, {
      failuresListed: true,
    });
    if (summary) {
      toast.done(summary.message);
      onAdded();
    }
    if (failed.length === 0) onClose();
  }

  return (
    <Dialog
      open
      title={planAddVerbLabel("file")}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button
            onClick={onClose}
            disabled={busy}
            disabledReason={PLAN_DOCUMENTS.adding}
          >{t`Cancel`}</Button>
          <Button
            variant="filled"
            busy={busy}
            onClick={() => inputRef.current?.click()}
          >
            {PLAN_DOCUMENTS.choose}
          </Button>
        </>
      }
    >
      <div className={classes.form}>
        <p className={classes.note}>{PLAN_DOCUMENTS.audience}</p>
        <p className={classes.note}>{PLAN_DOCUMENTS.limits}</p>
        <p className={classes.note}>{PLAN_DOCUMENTS.metadata}</p>
        {errors.map((error, at) => (
          <ErrorBanner key={at} message={error} />
        ))}
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          accept={PLAN_DOCUMENT_MIME_TYPES.join(",")}
          data-testid="plan-files-input"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            // Reset so choosing the same file again still fires.
            event.target.value = "";
            if (files.length > 0 && !busy) void add(files);
          }}
        />
      </div>
    </Dialog>
  );
}
