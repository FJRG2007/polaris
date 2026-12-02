/**
 * What only Status pages's code answers about sharing its things: who may hand one
 * out, who owns it, and where it opens. Asked by the dashboard's sharing layer
 * through the extension (`shareResolvers`); the words are the manifest's.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];
type AppShareResolver = Awaited<ReturnType<NonNullable<AppExtension["shareResolvers"]>>>[string];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const statusShareResolvers: Readonly<Record<string, AppShareResolver>> = {
    "status.page": {
        // Whoever runs status pages decides who else keeps one up to date.
        mayShare: async (actor, subjectId) =>
            UUID.test(subjectId) &&
            (await host.session.sessionCan(actor, "status.manage")) &&
            (await prisma.statusPage.findUnique({ where: { id: subjectId }, select: { id: true } })) !== null,
        owners: async (subjectIds) =>
            (
                await prisma.statusPage.findMany({
                    where: { id: { in: [...subjectIds] } },
                    select: { id: true, createdById: true }
                })
            ).map((row) => [row.id, row.createdById] as const),
        href: (subjectId) => `/status-pages/${subjectId}`
    }
};
