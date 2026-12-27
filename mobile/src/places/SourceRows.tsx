// A place's source links as its page lists them, for the place page and the
// plan place sheet. Only http(s) opens (`placeSources`).
import { Linking } from "react-native";
import { t, type PlaceSource } from "@logjam/shared";

import { Row } from "../ui";

export function SourceRows({
  sources,
  onError,
}: {
  sources: PlaceSource[];
  onError: (message: string) => void;
}) {
  return sources.map((source, index) => (
    <Row
      key={index}
      icon={source.linkable ? "openExternal" : "link"}
      title={source.label}
      subtitle={source.linkable ? source.host : undefined}
      onPress={
        source.linkable
          ? () => {
              Linking.openURL(source.url).catch(() =>
                onError(t`Couldn't open that link.`),
              );
            }
          : undefined
      }
    />
  ));
}
