import { DatabaseSync } from "node:sqlite";

/**
 * A real SQLite file for a test, opened without the flush to disk SQLite does
 * at every commit. Nothing here has to survive a power cut, and on a CI runner
 * whose disk stalls those flushes alone outlast a test's timeout.
 */
export function openSqliteFile(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA synchronous = OFF");
  } catch {
    // Not a database: the caller's own first statement says so, as on a phone.
  }
  return db;
}
