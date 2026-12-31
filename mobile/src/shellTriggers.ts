// Which background triggers `AppShell` arms for an account state. A guest arms
// none of the account-backed ones (sync, topo auto-download, the plans poll,
// the inbox refresh): they could only 401, and sync not running is what makes
// guest mode "don't sync yet" (ADR 0007). The place registry refresh is armed
// for everyone: the file is public and comes from the CDN, not our API (ADR
// 0034); so are the river gauge histories (ADR 0044) and the saved areas' place
// names, which fetch nothing (offline/areaNames.ts).
//
// The registrars are passed in so a test needs none of the native modules they
// pull. Guard: `shellTriggers.test.ts`.
import type { AccountState } from "./auth/capabilities";

type Register = () => () => void;

export function registerShellTriggers(
  accountState: AccountState,
  registrars: {
    sync: Register;
    topoAutoDownload: Register;
    placeRegistryRefresh: Register;
    areaNames: Register;
    plansPoll: Register;
    inboxRefresh: Register;
    gaugeHistoryRefresh: Register;
  },
): () => void {
  const cleanups = [
    registrars.placeRegistryRefresh(),
    registrars.areaNames(),
    registrars.gaugeHistoryRefresh(),
  ];
  if (accountState !== "guest") {
    cleanups.push(
      registrars.sync(),
      registrars.topoAutoDownload(),
      registrars.plansPoll(),
      registrars.inboxRefresh(),
    );
  }
  return () => cleanups.forEach((cleanup) => cleanup());
}
