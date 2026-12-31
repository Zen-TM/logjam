import { EtagMismatch, FetchSource, type RangeResponse } from "pmtiles";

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
    const fresh = new FetchSource(
      this.url,
      this.customHeaders,
      this.credentials,
    );
    fresh.mustReload = true;
    try {
      return await fresh.getBytes(offset, length, signal, etag);
    } catch (error) {
      // The archive was republished: PMTiles reads its header again from this
      // source, which must skip the cache too.
      if (error instanceof EtagMismatch) this.mustReload = true;
      throw error;
    }
  }
}
