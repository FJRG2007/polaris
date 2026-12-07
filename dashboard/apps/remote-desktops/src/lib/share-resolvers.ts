/**
 * What only Remote desktops' code answers about sharing a computer: who may
 * hand one out (whoever manages the app), who owns it and where it opens.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";
import { own } from "./own-permission";
import { COMPUTER_SUBJECT } from "../model/computers";

type AppExtension = AppHostTypes["AppExtension"];
type AppShareResolver = Awaited<ReturnType<NonNullable<AppExtension["shareResolvers"]>>>[string];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const remoteDesktopsShareResolvers: Readonly<Record<string, AppShareResolver>> = {
    [COMPUTER_SUBJECT]: {
        mayShare: async (actor, subjectId) =>
            UUID.test(subjectId) &&
            (await host.session.sessionCan(actor, own("remote-desktops.manage"))) &&
            (await prisma.remoteComputer.findUnique({ where: { id: subjectId }, select: { id: true } })) !== null,
        owners: async (subjectIds) =>
            (
                await prisma.remoteComputer.findMany({
                    where: { id: { in: [...subjectIds] } },
                    select: { id: true, createdById: true }
                })
            ).map((row) => [row.id, row.createdById] as const),
        href: () => "/remote-desktops"
    }
};
