/**
 * What only the Calendar's code answers about sharing its things: who may hand one
 * out, who owns it, and where it opens. Asked by the dashboard's sharing layer
 * through the extension (`shareResolvers`); the words are the manifest's.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];
type AppShareResolver = Awaited<ReturnType<NonNullable<AppExtension["shareResolvers"]>>>[string];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const calendarShareResolvers: Readonly<Record<string, AppShareResolver>> = {
    "calendar.calendar": {
        // A calendar's owner hands it to a role; the people and teams it is
        // shared with are kept, and shared, by the Calendar itself.
        mayShare: async (actor, subjectId) =>
            UUID.test(subjectId) &&
            (await prisma.calendar.findFirst({
                where: { id: subjectId, ownerId: actor.id, trashedAt: null },
                select: { id: true }
            })) !== null,
        owners: async (subjectIds) =>
            (
                await prisma.calendar.findMany({
                    where: { id: { in: [...subjectIds] } },
                    select: { id: true, ownerId: true }
                })
            ).map((row) => [row.id, row.ownerId] as const),
        href: () => "/calendar"
    },
    "calendar.booking": {
        // A booking page's owner chooses its co-hosts.
        mayShare: async (actor, subjectId) =>
            UUID.test(subjectId) &&
            (await prisma.calendarBookingPage.findFirst({
                where: { id: subjectId, ownerId: actor.id },
                select: { id: true }
            })) !== null,
        owners: async (subjectIds) =>
            (
                await prisma.calendarBookingPage.findMany({
                    where: { id: { in: [...subjectIds] } },
                    select: { id: true, ownerId: true }
                })
            ).map((row) => [row.id, row.ownerId] as const),
        href: (subjectId) => `/calendar/booking/${subjectId}`
    }
};
