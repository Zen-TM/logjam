// A plan's PDF, full screen, laid out as the photo viewer is (`MediaViewer`):
// one column of pages to scroll and zoom, drawn by the renderer the GeoPDF
// import uses. Whole pages are drawn at the screen's width; once a zoom or a
// scroll ends, the part on screen is drawn again over them at full sharpness,
// so memory stays about a screen's worth however far in it goes.
//
// PRIVACY: a page's picture is written to the scratch store (wiped with the
// account) and deleted when it goes off screen or the viewer closes.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  PixelRatio,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PLAN_DOCUMENTS, t, THEME_SCHEMES } from "@logjam/shared";

import LogjamPdfRenderer from "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule";
import { scratchFileUri } from "../offline/localStores";
import { ON_SCRIM, scrim, spacing, textRoles } from "../theme";
import { Icon, IconButton } from "../ui";
import { createPdfGestures } from "./pdfGestures";
import {
  contentHeight,
  layoutPages,
  currentPage,
  pagesInView,
  sharpParts,
  wholePage,
  type PageBox,
  type PageSize,
  type PdfPart,
  type PdfView,
  type Stage,
} from "./pdfLayout";

// As in `MediaViewer`: on black, whatever scheme Logjam GPS is in.
const chrome = THEME_SCHEMES.sandstone.tokens;

type Doc = { handle: number; pages: PageSize[] };
type Drawn = PdfPart & { uri: string };

const drop = (uri: string) =>
  void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});

async function draw(handle: number, part: PdfPart): Promise<Drawn> {
  const uri = await scratchFileUri(`pdf-${Crypto.randomUUID()}.png`);
  await LogjamPdfRenderer.renderRegion(
    handle,
    part.page,
    part.rect,
    part.pxWidth,
    part.pxHeight,
    uri,
  );
  return { ...part, uri };
}

export function PdfViewer({
  uri,
  title,
  onClose,
}: {
  /** The PDF on this phone. */
  uri: string;
  title: string;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let closed = false;
    let handle: number | null = null;
    const shut = (open: number) =>
      void LogjamPdfRenderer.close(open).catch(() => {});
    // Inside `then`: iOS has no renderer yet, so `open` itself throws there.
    Promise.resolve()
      .then(() => LogjamPdfRenderer.open(uri))
      .then((opened) => {
        if (closed) return shut(opened.handle);
        handle = opened.handle;
        setDoc({ handle, pages: opened.pages });
      })
      // Damaged, or locked with a password. Never the file's name or path.
      .catch(() => {
        if (!closed) setFailed(true);
      });
    return () => {
      closed = true;
      if (handle !== null) shut(handle);
    };
  }, [uri]);

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.backdrop,
          {
            paddingTop: insets.top + spacing(1),
            paddingBottom: insets.bottom + spacing(1),
          },
        ]}
      >
        {/* The second veil `MediaViewer` draws, for the same reason. */}
        <View style={styles.veil} pointerEvents="none" />
        <View style={styles.topBar}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <IconButton
            icon="close"
            accessibilityLabel={t`Close`}
            onPhoto
            size={22}
            onPress={onClose}
          />
        </View>
        {doc ? (
          <Pages doc={doc} />
        ) : (
          <View style={styles.message}>
            {failed ? (
              <>
                <Icon idea="attachment" size={28} color={chrome.textMuted} />
                <Text style={styles.notice}>{PLAN_DOCUMENTS.pdfFailed}</Text>
              </>
            ) : (
              <ActivityIndicator color={chrome.accent} size="large" />
            )}
          </View>
        )}
      </View>
    </Modal>
  );
}

function Pages({ doc }: { doc: Doc }) {
  const [gestures] = useState(createPdfGestures);
  const [stage, setStage] = useState<(Stage & { top: number }) | null>(null);
  const boxes = useMemo(
    () => (stage ? layoutPages(doc.pages, stage.width) : []),
    [doc, stage],
  );
  const [range, setRange] = useState({ first: 0, last: 0 });
  const [page, setPage] = useState(0);
  const [sharp, setSharp] = useState<Drawn[]>([]);
  // Whole pages are drawn one at a time, so one flung past is never drawn.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (!stage) return;
    let live = true;
    let turn = 0;
    let shown: Drawn[] = [];
    const moved = (view: PdfView) => {
      const next = pagesInView(boxes, view, stage);
      setRange((was) =>
        was.first === next.first && was.last === next.last ? was : next,
      );
      setPage(currentPage(boxes, view, stage));
    };
    const settled = async (view: PdfView) => {
      const mine = ++turn;
      const current = () => live && mine === turn;
      const drawn: Drawn[] = [];
      try {
        for (const part of sharpParts(boxes, view, stage, PixelRatio.get())) {
          if (!current()) break;
          drawn.push(await draw(doc.handle, part));
        }
      } catch (err) {
        // The whole page stays, softer. Closing mid-draw ends here too.
        if (live) console.error("PDF part not drawn", (err as Error).name);
      }
      if (!current()) return drawn.forEach((part) => drop(part.uri));
      const old = shown;
      shown = drawn;
      setSharp(drawn);
      old.forEach((part) => drop(part.uri));
    };
    gestures.listen(moved, (view) => void settled(view));
    gestures.setBounds(stage, boxes);
    return () => {
      live = false;
      gestures.stop();
      shown.forEach((part) => drop(part.uri));
      setSharp([]);
    };
  }, [boxes, doc, gestures, stage]);

  const count = doc.pages.length;
  return (
    <>
      <View
        style={styles.stage}
        onLayout={(event) => {
          const { width, height, y } = event.nativeEvent.layout;
          setStage((was) =>
            was?.width === width && was.height === height && was.top === y
              ? was
              : { width, height, top: y },
          );
        }}
        {...gestures.handlers}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.content,
            {
              height: contentHeight(boxes),
              transform: [
                { translateX: gestures.x },
                { translateY: gestures.y },
                { scale: gestures.scale },
              ],
            },
          ]}
        >
          {stage
            ? boxes.map((box, at) =>
                // One either side of what shows, so a scroll finds it drawn.
                at < range.first - 1 || at > range.last + 1 ? null : (
                  <WholePage
                    // A new stage draws every page afresh.
                    key={`${at}:${stage.width}`}
                    doc={doc}
                    box={box}
                    page={at}
                    width={stage.width}
                    queueRef={queueRef}
                  />
                ),
              )
            : null}
          {sharp.map((part) => (
            <Picture key={part.uri} part={part} />
          ))}
        </Animated.View>
      </View>
      {count > 1 ? (
        <View style={styles.bottomBar}>
          <IconButton
            icon="back"
            accessibilityLabel={t`Previous page`}
            onPhoto
            size={22}
            onPress={() => gestures.step(-1)}
          />
          <Text style={styles.counter} accessibilityLiveRegion="polite">
            {`${page + 1} / ${count}`}
          </Text>
          <IconButton
            icon="forward"
            accessibilityLabel={t`Next page`}
            onPhoto
            size={22}
            onPress={() => gestures.step(1)}
          />
        </View>
      ) : null}
    </>
  );
}

function WholePage({
  doc,
  box,
  page,
  width,
  queueRef,
}: {
  doc: Doc;
  box: PageBox;
  page: number;
  width: number;
  queueRef: { current: Promise<unknown> };
}) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  useEffect(() => {
    let live = true;
    let mine: string | null = null;
    queueRef.current = queueRef.current.then(async () => {
      if (!live) return;
      try {
        const part = wholePage(box, page, width, PixelRatio.get());
        const next = await draw(doc.handle, part);
        if (!live) return drop(next.uri);
        mine = next.uri;
        setDrawn(next);
      } catch (err) {
        if (live) console.error("PDF page not drawn", (err as Error).name);
      }
    });
    return () => {
      live = false;
      if (mine) drop(mine);
    };
  }, [box, doc, page, queueRef, width]);
  return (
    <View
      accessible
      accessibilityLabel={t`Page ${page + 1} of ${doc.pages.length}`}
      style={[styles.page, { top: box.top, height: box.height }]}
    >
      {drawn ? <Picture part={{ ...drawn, top: 0 }} /> : null}
    </View>
  );
}

function Picture({ part }: { part: Drawn }) {
  const { uri, left, top, width, height } = part;
  return (
    <Image
      source={{ uri }}
      fadeDuration={0}
      // Drawn at the size it shows: Android would otherwise soften it.
      resizeMethod="none"
      resizeMode="stretch"
      style={{ position: "absolute", left, top, width, height }}
    />
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: scrim.photo },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: scrim.photo },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
    paddingHorizontal: spacing(1),
  },
  title: {
    ...textRoles.body,
    color: ON_SCRIM,
    flex: 1,
    paddingLeft: spacing(1),
  },
  stage: { flex: 1, marginVertical: spacing(1), overflow: "hidden" },
  content: { width: "100%", transformOrigin: [0, 0, 0] },
  page: { position: "absolute", left: 0, right: 0, backgroundColor: ON_SCRIM },
  message: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing(1),
    paddingHorizontal: spacing(4),
  },
  notice: { ...textRoles.body, color: chrome.text, textAlign: "center" },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(1),
  },
  counter: { ...textRoles.body, color: ON_SCRIM },
});
