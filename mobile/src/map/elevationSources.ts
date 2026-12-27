// Which off-device elevation sources a lookup may use.
//
// Its own module, free of React Native imports, so it can be unit-tested:
// `useElevationProfile` pulls in apiFetch and the account context, which drag
// in the whole RN runtime.
//
// The tiles saved on the device are always read and are deliberately NOT in
// here — this decides only what may leave the phone.
/**
 * Which off-device sources this lookup may use.
 *
 * Pure so the rule has a test (elevationSources.test.ts): a guest cannot use
 * the API, so getting it wrong silently drops the only source they have.
 */
export function planElevationSources({ isGuest }: { isGuest: boolean }): {
  api: boolean;
  tiles: boolean;
} {
  // A guest cannot authenticate the API call, so the public tiles are their
  // only network source.
  return { api: !isGuest, tiles: true };
}
