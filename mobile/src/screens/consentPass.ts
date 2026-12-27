import { isNoResponse } from "../api/noResponse";

/**
 * Whether a failed consent PATCH still lets the user in for this session. A new
 * account stays gated: it has no username or age answer on record.
 */
export function mayPassUnrecorded(err: unknown, newAccount: boolean): boolean {
  return !newAccount && isNoResponse(err);
}
