// Whether a report may point at an item: the reporter can see it, and the
// reported person is the one who shared it. Every check goes through the same
// helpers that decide what the reporter may read (placeAccess.ts,
// shareAccess.ts, planAccess.ts), so a report is never a way to learn that an
// id exists. A miss and a hidden one are the same 404. Guard:
// src/__tests__/reports.test.ts.
import { say, type ReportItemType } from "@logjam/shared";
import prisma from "../services/prisma";
import { AppError } from "../middleware/errorHandler";
import { getPlaceRole } from "./placeAccess";
import { loadEntityRole } from "./shareAccess";
import { placeIdOfMedia } from "./mediaLink";

function noItem(): AppError {
  return new AppError(404, say`Couldn't find that to report.`);
}

async function activeIn(planId: string, userId: string): Promise<boolean> {
  const row = await prisma.tripPlanMember.findUnique({
    where: { planId_userId: { planId, userId } },
    select: { status: true },
  });
  return row?.status === "active";
}

async function placeSharedFrom(
  placeId: string,
  reporterId: string,
  reportedId: string,
): Promise<boolean> {
  const place = await prisma.place.findUnique({
    where: { id: placeId },
    select: { id: true, ownerId: true },
  });
  return (
    place !== null &&
    place.ownerId === reportedId &&
    (await getPlaceRole(reporterId, place)) === "shared"
  );
}

export async function requireReportableItem(
  reporterId: string,
  reportedId: string,
  item: { type: ReportItemType; id: string },
): Promise<void> {
  const ok = await (async () => {
    switch (item.type) {
      case "place":
        return placeSharedFrom(item.id, reporterId, reportedId);
      case "route":
      case "topoJob": {
        const loaded = await loadEntityRole(reporterId, item.type, item.id);
        return loaded?.role === "shared" && loaded.ownerId === reportedId;
      }
      case "plan":
        return (
          (await activeIn(item.id, reporterId)) &&
          (await activeIn(item.id, reportedId))
        );
      case "photo": {
        const media = await prisma.media.findUnique({
          where: { id: item.id },
          select: {
            ownerId: true,
            planId: true,
            addedById: true,
            linkedType: true,
            linkedId: true,
            origin: true,
          },
        });
        // A standalone file (an import, a recording) is nobody else's to see.
        if (!media || media.origin !== null) return false;
        if (media.ownerId !== null) {
          const placeId = placeIdOfMedia(media);
          return (
            media.ownerId === reportedId &&
            placeId !== null &&
            (await placeSharedFrom(placeId, reporterId, reportedId))
          );
        }
        return (
          media.planId !== null &&
          media.addedById === reportedId &&
          (await activeIn(media.planId, reporterId))
        );
      }
    }
  })();
  if (!ok) throw noItem();
}
