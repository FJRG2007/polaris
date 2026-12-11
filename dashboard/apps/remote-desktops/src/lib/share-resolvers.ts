/**
 * What only Remote desktops' code answers about sharing a computer: who may
 * hand one out (whoever manages computers in the workspace it belongs to), who
 * owns it, which organization it belongs to and where it opens.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import type { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";
import { managesIn } from "./access";
import { COMPUTER_SUBJECT } from "../model/computers";

type AppExtension = AppHostTypes["AppExtension"];
type AppShareResolver = Awaited<ReturnType<NonNullable<AppExtension["shareResolvers"]>>>[string];
type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const remoteDesktopsShareResolvers: Readonly<Record<string, AppShareResolver>> = {
    [COMPUTER_SUBJECT]: {
        mayShare: async (actor, subjectId) => {
            if (!UUID.test(subjectId)) return false;
            const row = await prisma.remoteComputer.findUnique({ where: { id: subjectId }, select: { orgId: true } });
            // The sharing service hands over the caller's whole session user (a role
            // preview included); the resolver type only promises its id and isAdmin.
            return row !== null && (await managesIn(actor as SessionUser, row.orgId));
        },
        owners: async (subjectIds) =>
            (
                await prisma.remoteComputer.findMany({
                    where: { id: { in: [...subjectIds] } },
                    select: { id: true, createdById: true }
                })
            ).map((row) => [row.id, row.createdById] as const),
        ownerOrg: async (subjectId) =>
            (await prisma.remoteComputer.findUnique({ where: { id: subjectId }, select: { orgId: true } }))?.orgId ?? null,
        href: () => "/remote-desktops"
    }
};
