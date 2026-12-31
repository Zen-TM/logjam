import type { IncomingMessage, ServerResponse } from "node:http";

export function masterCache(options?: {
  cdn?: string;
  dir?: string;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
