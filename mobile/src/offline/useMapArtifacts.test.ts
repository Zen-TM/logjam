import { describe, expect, it, vi } from "vitest";

import type { MapArtifact } from "../map/sourceResolver";

import { ensureNswStore } from "./nswStore";
import { listArtifacts } from "./registryDb";
import { artifactsRefresher, type MapArtifactsState } from "./useMapArtifacts";

vi.mock("./registryDb", () => ({
  listArtifacts: vi.fn(),
  onRegistryChanged: vi.fn(),
}));
vi.mock("./nswStore", () => ({
  ensureNswStore: vi.fn(),
  interimNswStore: (drawn: string | null) => drawn ?? "newest",
  sweepNswStores: vi.fn(() => Promise.resolve()),
}));

const rows = (id: string) => [{ id } as MapArtifact];
const tick = () => new Promise((resolve) => setTimeout(resolve));

function harness() {
  let state: MapArtifactsState = {
    artifacts: [],
    nswStore: null,
    nswCopyBytes: 0,
    loaded: false,
  };
  const read = artifactsRefresher((next) => {
    state = next(state);
  });
  return { read, state: () => state };
}

describe("artifactsRefresher", () => {
  // Mutation: await the merge before publishing: every saved map and the app
  // lock wait on a copy.
  it("publishes the artifacts before the NSW file is built", async () => {
    let built!: (store: { path: string; copyBytes: number }) => void;
    vi.mocked(listArtifacts).mockResolvedValue(rows("a"));
    vi.mocked(ensureNswStore).mockReturnValue(
      new Promise((resolve) => {
        built = resolve;
      }),
    );
    const { read, state } = harness();
    const done = read();
    await tick();
    expect(state()).toMatchObject({ loaded: true, nswStore: "newest" });
    built({ path: "merged", copyBytes: 7 });
    await done;
    expect(state()).toMatchObject({ nswStore: "merged", nswCopyBytes: 7 });
  });

  // Mutation: publish every refresh as it lands.
  it("drops a refresh that a newer one has overtaken", async () => {
    let late!: (r: MapArtifact[]) => void;
    vi.mocked(listArtifacts)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          late = resolve;
        }),
      )
      .mockResolvedValue(rows("new"));
    vi.mocked(ensureNswStore).mockResolvedValue({ path: "p", copyBytes: 0 });
    const { read, state } = harness();
    const old = read();
    await read();
    late(rows("old"));
    await old;
    expect(state().artifacts).toEqual(rows("new"));
  });
});
