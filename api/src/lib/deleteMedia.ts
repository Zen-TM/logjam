// Deleting an account's own media when several rows can hold one stored file:
// the same photo added to a trip and to a place is two rows with the same S3
// keys, charged to the quota once.
import { Prisma } from "@prisma/client";
import type { DbClient } from "./storageQuota";

/**
 * Hold the account's row until the transaction ends, so a photo can't gain a
 * second row while its last one is being deleted. Every writer that adds or
 * drops a row on a stored file takes it first. Guard:
 * __tests__/sharedPhotos.test.ts ("is freed once by two deletes at once").
 */
export const lockAccount = (tx: DbClient, id: string) =>
  tx.$queryRaw`SELECT 1 FROM users WHERE id = ${id} FOR NO KEY UPDATE`;

/**
 * Delete the rows `where` names and return what that freed: the bytes to take
 * off the quota, and the S3 keys no other row holds. Delete the keys AFTER the
 * transaction commits, best effort: a row must never outlive its file, and
 * lib/mediaOrphanSweeper.ts collects a file that outlives its rows.
 *
 * Counts only rows this transaction deleted, so two deletes racing over the
 * same place or trip don't free its bytes twice. Guard: "DELETE /places/:id
 * racing itself" in src/__tests__/places.test.ts.
 */
export async function deleteOwnedMedia(
  tx: Prisma.TransactionClient,
  ownerId: string,
  where: Prisma.Sql,
): Promise<{ count: number; freedBytes: bigint; freedKeys: string[] }> {
  await lockAccount(tx, ownerId);
  const deleted = await tx.$queryRaw<
    { bytes: bigint; display: string; thumbnail: string | null }[]
  >(Prisma.sql`
    DELETE FROM media WHERE owner_id = ${ownerId} AND (${where})
    RETURNING file_size_bytes AS bytes, s3_key_display AS display,
      s3_key_thumbnail AS thumbnail
  `);
  // One entry per stored file: a trip and its place can go in one delete.
  const files = new Map(deleted.map((row) => [row.display, row]));
  const stillHeld = await tx.media.findMany({
    where: { s3KeyDisplay: { in: [...files.keys()] } },
    select: { s3KeyDisplay: true },
  });
  for (const row of stillHeld) files.delete(row.s3KeyDisplay);
  const freed = [...files.values()];
  return {
    count: deleted.length,
    freedBytes: freed.reduce((sum, row) => sum + row.bytes, 0n),
    freedKeys: freed.flatMap((row) =>
      row.thumbnail ? [row.display, row.thumbnail] : [row.display],
    ),
  };
}
