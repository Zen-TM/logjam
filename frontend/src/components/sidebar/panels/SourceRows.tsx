// A place's source links as its page lists them, for the place page and the
// plan place page. Only http(s) becomes a link (`placeSources`).
import type { PlaceSource } from "@logjam/shared";
import { IconTile, Row } from "../../../ui";

export default function SourceRows({ sources }: { sources: PlaceSource[] }) {
  return sources.map((source, index) => (
    <Row
      key={index}
      leading={
        <IconTile
          icon={source.linkable ? "openExternal" : "link"}
          hue="var(--color-neutral)"
        />
      }
      title={source.label}
      subtitle={source.linkable ? source.host : undefined}
      href={source.linkable ? source.url : undefined}
      external={source.linkable}
    />
  ));
}
