import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Image,
  Modal,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useVideoPlayer, VideoView } from "expo-video";
import { mediaCategory, THEME_SCHEMES, t } from "@logjam/shared";

import { ON_SCRIM, scrim, spacing, textRoles } from "../theme";
import { ensureDisplayCached } from "../sync/mediaCache";
import type { MirrorMedia } from "../sync/mirrorStore";
import { IconButton, Icon } from "../ui";
import { wrapPages } from "./wrapPages";

// A photo is judged against black (`scrim.photo`), so the viewer's chrome
// always wears a DARK scheme's colours, whatever Logjam GPS is painted in: a
// light scheme's ink would vanish into the backdrop.
const photoChrome = THEME_SCHEMES.sandstone.tokens;

/** What the viewer needs of an item. A plan's photo, not a mirror row, gives
 *  its downloaded copy or its URL as `localDisplayPath`. */
export type ViewerMedia = Pick<
  MirrorMedia,
  "id" | "mediaType" | "filename" | "localDisplayPath"
>;

/**
 * Full-screen viewer for a trip's, place's or plan's attachments, laid out as
 * Logjam Web's is on a phone (`frontend/src/components/media/Lightbox.tsx`):
 * the controls sit above and below the photo, never on it or on a video's
 * transport controls.
 *
 * Paged, not single-item: you arrive from one thumbnail but you are looking
 * through a set, so it swipes between items, wrapping at the ends, and offers
 * arrows for the same move (a swipe is invisible to a first-time user, and one
 * hand may be holding a rope).
 *
 * Each page resolves its own full-resolution file lazily and caches it, so
 * opening the viewer costs the item and its neighbours, not the whole trip's
 * worth.
 *
 * PRIVACY: everything shown is already on the device; the viewer adds no
 * network access of its own beyond the authed media fetch the cache performs,
 * or a plan photo's presigned URL while it isn't downloaded.
 */
export function MediaViewer({
  items,
  startIndex,
  onClose,
}: {
  items: readonly ViewerMedia[];
  startIndex: number;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const width = Dimensions.get("window").width;
  const listRef = useRef<FlatList<number>>(null);
  // As they were on opening: a sync that adds or removes one behind the viewer
  // would change which item every page shows.
  const [shown] = useState(items);
  const count = shown.length;
  const [{ pages, startPage }] = useState(() => {
    const { pageCount, startPage } = wrapPages(count, startIndex);
    return { pages: Array.from({ length: pageCount }, (_, i) => i), startPage };
  });
  const [page, setPage] = useState(startPage);

  const onScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setPage(Math.round(event.nativeEvent.contentOffset.x / width));
  };

  const go = (delta: number) => {
    const next = Math.min(pages.length - 1, Math.max(0, page + delta));
    setPage(next);
    listRef.current?.scrollToOffset({ offset: next * width, animated: true });
  };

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
        {/* A second veil, as on Logjam Web: a light page still reads through
            one, behind the count. */}
        <View style={styles.veil} pointerEvents="none" />

        <View style={styles.topBar}>
          <IconButton
            icon="close"
            accessibilityLabel={t`Close`}
            onPhoto
            size={22}
            onPress={onClose}
          />
        </View>

        <FlatList
          ref={listRef}
          style={styles.stage}
          data={pages}
          horizontal
          keyboardShouldPersistTaps="handled"
          pagingEnabled
          initialScrollIndex={startPage}
          getItemLayout={(_data, itemIndex) => ({
            length: width,
            offset: width * itemIndex,
            index: itemIndex,
          })}
          keyExtractor={String}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onScrollEnd}
          // The visible page and one either side: each mounted video holds a
          // decoder, and each mounted page fetches its file.
          initialNumToRender={1}
          windowSize={3}
          extraData={page}
          renderItem={({ item: pageIndex }) => (
            <View style={{ width }}>
              <MediaPage
                item={shown[pageIndex % count]}
                active={pageIndex === page}
              />
            </View>
          )}
        />

        {count > 1 ? (
          <View style={styles.bottomBar}>
            <IconButton
              icon="back"
              accessibilityLabel={t`Previous attachment`}
              onPhoto
              size={22}
              onPress={() => go(-1)}
            />
            <Text style={styles.counter} accessibilityLiveRegion="polite">
              {`${(page % count) + 1} / ${count}`}
            </Text>
            <IconButton
              icon="forward"
              accessibilityLabel={t`Next attachment`}
              onPhoto
              size={22}
              onPress={() => go(1)}
            />
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

/** One page: resolves its own file, then renders by category. */
function MediaPage({ item, active }: { item: ViewerMedia; active: boolean }) {
  const [uri, setUri] = useState<string | null>(item.localDisplayPath ?? null);
  const [state, setState] = useState<"idle" | "loading" | "missing">(
    item.localDisplayPath ? "idle" : "loading",
  );
  const category = mediaCategory(item.mediaType);
  // Another item with no file yet starts loading again, as the fetch below
  // re-runs for it.
  const [itemId, setItemId] = useState(item.id);
  if (item.id !== itemId) {
    setItemId(item.id);
    if (uri === null) setState("loading");
  }

  useEffect(() => {
    if (uri !== null) return;
    let cancelled = false;
    ensureDisplayCached(item.id)
      .then((cached) => {
        if (cancelled) return;
        if (cached) {
          setUri(cached);
          setState("idle");
        } else {
          setState("missing");
        }
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!cancelled) setState("missing");
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, uri]);

  if (state === "loading") {
    return (
      <View style={styles.page}>
        <ActivityIndicator color={photoChrome.accent} size="large" />
      </View>
    );
  }

  if (state === "missing" || uri === null) {
    return (
      <View style={styles.page}>
        <Icon idea="offline" size={28} color={photoChrome.textMuted} />
        <Text
          style={styles.notice}
        >{t`Not downloaded to this phone yet. It will appear once you have signal.`}</Text>
      </View>
    );
  }

  if (category === "video") return <VideoPage uri={uri} active={active} />;

  if (category === "track") {
    return (
      <View style={styles.page}>
        <Icon idea="map" size={28} color={photoChrome.textMuted} />
        <Text style={styles.notice}>{item.filename ?? t`Route file`}</Text>
        <Text style={styles.noticeMuted}>{t`Routes open on the map.`}</Text>
      </View>
    );
  }

  return (
    <Image
      source={{ uri }}
      style={styles.image}
      resizeMode="contain"
      accessible
      accessibilityLabel={item.filename ?? t`Attachment`}
    />
  );
}

/**
 * A video page. The player is created per page but only plays while the page is
 * the visible one — swiping away pauses it rather than leaving audio running
 * behind the next photo.
 */
function VideoPage({ uri, active }: { uri: string; active: boolean }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });

  useEffect(() => {
    if (active) player.play();
    else player.pause();
  }, [active, player]);

  return (
    <VideoView
      style={styles.image}
      player={player}
      fullscreenOptions={{ enable: true }}
      contentFit="contain"
      nativeControls
    />
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: scrim.photo },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: scrim.photo },
  page: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing(1),
    paddingHorizontal: spacing(4),
  },
  image: { flex: 1, width: "100%" },
  notice: {
    ...textRoles.body,
    color: photoChrome.text,
    textAlign: "center",
  },
  noticeMuted: {
    ...textRoles.detail,
    color: photoChrome.textMuted,
    textAlign: "center",
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: spacing(1),
  },
  stage: { flex: 1, marginVertical: spacing(1) },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(1),
  },
  counter: { ...textRoles.body, color: ON_SCRIM },
});
