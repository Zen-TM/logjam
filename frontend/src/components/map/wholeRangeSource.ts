import { FetchSource, type RangeResponse } from "pmtiles";

/**
 * A PMTiles archive over HTTP whose ranges arrive whole. MapLibre cancels a
 * tile it no longer needs, and Chrome can then answer the next request for the
 * same range from its cache with only the part that had arrived, as a success:
 * a tile that does not decode. A short answer is asked for once more, past the
 * cache.
 */
export class WholeRangeSource extends FetchSource {
  override async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    const range = await super.getBytes(offset, length, signal, etag);
    if (range.data.byteLength >= length) return range;
    const fresh = new FetchSource(this.url);
    fresh.mustReload = true;
    return fresh.getBytes(offset, length, signal, etag);
  }
}
