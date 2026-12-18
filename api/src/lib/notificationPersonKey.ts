import { PLAN_PERSON_KEY } from "./planMembership";

/**
 * The non-plan notification types that name a user other than their
 * recipient, and the payload key that holds that user: the counterpart of
 * PLAN_PERSON_KEY. Read by the account purge (routes/users.ts) and by a block
 * (routes/blocks.ts), which delete what names a person.
 * Guard: routes/accountPurge.unit.test.ts ("every type naming a person has its
 * payload key in the declaration").
 */
export const OTHER_PERSON_KEY = {
  place_shared: "sharedById",
  item_shared: "sharedById",
  file_sent: "sentById",
  friend_request: "requesterId",
  friend_request_accepted: "acceptedById",
} as const;

/** Every payload key that names another person, plan or not. */
export const PERSON_KEYS: string[] = [
  ...new Set([
    ...Object.values(PLAN_PERSON_KEY),
    ...Object.values(OTHER_PERSON_KEY),
  ]),
];
