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

import { radius, scrim, spacing, textRoles, withAlpha, veil } from "../theme";
import { ensureDisplayCached } from "../sync/mediaCache";
import type { MirrorMedia } from "../sync/mirrorStore";
import { IconButton, Icon } from "../ui";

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
 * Full-screen viewer for a trip's, place's or plan's attachments.
 *
 * Paged, not single-item: you arrive from one thumbnail but you are looking
 * through a set, so it swipes horizontally between items and offers arrows for
 * the same move (a swipe is invisible to a first-time user, and one hand may be
 * holding a rope). A counter says where you are in the set.
 *
 * Each page resolves its own full-resolution file lazily and caches it, so
 * opening the viewer costs one download, not the whole trip's worth.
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
  const listRef = useRef<FlatList<ViewerMedia>>(null);
  const [index, setIndex] = useState(startIndex);

  const onScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(event.nativeEvent.contentOffset.x / width);
    if (next !== index) setIndex(next);
  };

  const go = (delta: number) => {
    const next = Math.min(items.length - 1, Math.max(0, index + delta));
    if (next === index) return;
    setIndex(next);
    listRef.current?.scrollToOffset({ offset: next * width, animated: true });
  };

  const current = items[index];

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <FlatList
          ref={listRef}
          data={items}
          horizontal
          keyboardShouldPersistTaps="handled"
          pagingEnabled
          initialScrollIndex={startIndex}
          getItemLayout={(_data, itemIndex) => ({
            length: width,
            offset: width * itemIndex,
            index: itemIndex,
          })}
          keyExtractor={(item) => item.id}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onScrollEnd}
          // Only the visible page mounts a player; a mounted video decoder per
          // attachment would stall the whole viewer on a trip with several.
          renderItem={({ item, index: pageIndex }) => (
            <View style={{ width }}>
              <MediaPage item={item} active={pageIndex === index} />
            </View>
          )}
        />

        <View style={[styles.topBar, { paddingTop: insets.top + spacing(1) }]}>
          {/* An empty pill still draws its backdrop: one item gets none. */}
          {items.length > 1 ? (
            <Text
              style={styles.counter}
            >{`${index + 1} / ${items.length}`}</Text>
          ) : (
            <View />
          )}
          <IconButton
            icon="close"
            accessibilityLabel={t`Close`}
            color={photoChrome.text}
            onPress={onClose}
          />
        </View>

        {/* Arrows sit at the vertical middle, over the media's own edges —
            along the bottom they land on a video's transport controls, which is
            the one place they must not be. `box-none` so the space between them
            still belongs to the page underneath. */}
        {items.length > 1 ? (
          <View style={styles.arrowRow} pointerEvents="box-none">
            <View style={styles.arrowSlot}>
              {index > 0 ? (
                <IconButton
                  icon="back"
                  accessibilityLabel={t`Previous attachment`}
                  color={photoChrome.text}
                  filled
                  onPress={() => go(-1)}
                />
              ) : null}
            </View>
            <View style={styles.arrowSlot}>
              {index < items.length - 1 ? (
                <IconButton
                  icon="forward"
                  accessibilityLabel={t`Next attachment`}
                  color={photoChrome.text}
                  filled
                  onPress={() => go(1)}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        <View
          style={[
            styles.bottomBar,
            { paddingBottom: insets.bottom + spacing(1) },
          ]}
        >
          <Text style={styles.caption} numberOfLines={1}>
            {current?.filename ?? ""}
          </Text>
        </View>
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

  return <Image source={{ uri }} style={styles.image} resizeMode="contain" />;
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
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(1),
  },
  counter: {
    ...textRoles.control,
    color: photoChrome.text,
    backgroundColor: withAlpha(photoChrome.page, veil.dim),
    borderRadius: radius.pill,
    paddingHorizontal: spacing(1.5),
    paddingVertical: spacing(0.25),
    overflow: "hidden",
  },
  arrowRow: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(1),
  },
  arrowSlot: { width: 40 },
  bottomBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing(1),
  },
  caption: {
    flex: 1,
    textAlign: "center",
    ...textRoles.detail,
    color: photoChrome.textMuted,
  },
});
