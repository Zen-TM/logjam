// Add photos or PDFs to a plan: who will see them and what a plan takes, said
// before the picker opens. Logjam Web's twin is
// frontend/src/components/plans/PlanAddFilesDialog.tsx.
import { useRef } from "react";
import { Text } from "react-native";
import { PLAN_DOCUMENTS, planAddVerbLabel } from "@logjam/shared";

import { makeStyles, muted } from "../theme";
import { BottomSheet, Row, type Glyph } from "../ui";
import type { PlanDocumentSource } from "./planDocuments";

const SOURCES: readonly {
  source: PlanDocumentSource;
  icon: Glyph;
  title: string;
}[] = [
  { source: "camera", icon: "camera", title: PLAN_DOCUMENTS.takePhoto },
  { source: "photos", icon: "photo", title: PLAN_DOCUMENTS.choosePhotos },
  { source: "pdf", icon: "attachment", title: PLAN_DOCUMENTS.choosePdf },
];

export function PlanAddFilesSheet({
  visible,
  onClose,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  /** Runs once the sheet has closed: a system picker can't open over one. */
  onPick: (source: PlanDocumentSource) => void;
}) {
  const styles = useStyles();
  const parked = useRef<PlanDocumentSource | null>(null);
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onClosed={() => {
        const source = parked.current;
        parked.current = null;
        if (source) onPick(source);
      }}
      title={planAddVerbLabel("file")}
    >
      <Text style={styles.note}>{PLAN_DOCUMENTS.audience}</Text>
      <Text style={styles.note}>{PLAN_DOCUMENTS.limits}</Text>
      <Text style={styles.note}>{PLAN_DOCUMENTS.metadata}</Text>
      {SOURCES.map(({ source, icon, title }) => (
        <Row
          key={source}
          icon={icon}
          title={title}
          onPress={() => {
            parked.current = source;
            onClose();
          }}
        />
      ))}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  note: { ...muted(theme, textRole.detail) },
}));
