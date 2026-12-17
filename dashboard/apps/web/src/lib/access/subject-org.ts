/**
 * Which organization owns a shareable thing, for the kinds that sit inside one.
 *
 * A grant over such a thing is judged by that organization's external sharing
 * level, wherever it is written and wherever it is read - including a row stored
 * before its organization was recorded, or before the thing moved to another. One small reader per kind, each a single
 * batched query, so a list of grants never costs a query per row.
 */

import { prisma } from "@polaris/db";
import type * as core from "@polaris/core";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OrgPairs = Promise<readonly (readonly [string, string | null | undefined])[]>;

/** The organization of what these ids stand for, one query per kind. */
const ORG_READERS: Partial<Record<core.CoreGrantSubject, (ids: string[]) => OrgPairs>> = {
    "note.note": async (ids) =>
        (
            await prisma.note.findMany({
                where: { id: { in: ids } },
                select: { id: true, space: { select: { orgId: true } } }
            })
        ).map((row) => [row.id, row.space?.orgId] as const),
    "task.task": async (ids) =>
        (
            await prisma.task.findMany({
                where: { id: { in: ids } },
                select: { id: true, space: { select: { orgId: true } } }
            })
        ).map((row) => [row.id, row.space?.orgId] as const),
    "task.folder": async (ids) =>
        (
            await prisma.taskFolder.findMany({
                where: { id: { in: ids } },
                select: { id: true, space: { select: { orgId: true } } }
            })
        ).map((row) => [row.id, row.space?.orgId] as const),
    "place.nas": async (ids) =>
        (
            await prisma.storageConnection.findMany({
                where: { id: { in: ids } },
                select: { id: true, orgId: true }
            })
        ).map((row) => [row.id, row.orgId] as const),
    "telemetry.project": async (ids) =>
        (
            await prisma.telemetryProject.findMany({
                where: { id: { in: ids } },
                select: { id: true, orgId: true }
            })
        ).map((row) => [row.id, row.orgId] as const),
    "mail.mailbox": async (ids) =>
        (
            await prisma.mailAccount.findMany({
                where: { id: { in: ids } },
                select: { id: true, orgId: true }
            })
        ).map((row) => [row.id, row.orgId] as const),
    "place.domain": async (ids) =>
        (
            await prisma.domain.findMany({
                where: { id: { in: ids } },
                select: {
                    id: true,
                    application: {
                        select: {
                            environment: { select: { project: { select: { orgId: true } } } }
                        }
                    }
                }
            })
        ).map((row) => [row.id, row.application?.environment?.project?.orgId] as const),
    "analytics.site": async (ids) =>
        (
            await prisma.application.findMany({
                where: { id: { in: ids } },
                select: {
                    id: true,
                    environment: { select: { project: { select: { orgId: true } } } }
                }
            })
        ).map((row) => [row.id, row.environment?.project?.orgId] as const)
};

/** Whether things of this kind can sit inside an organization, so that a grant
 *  over one is judged by that organization's external sharing level. */
export function subjectHasOrgOwner(subject: string): boolean {
    return subject in ORG_READERS;
}

/**
 * The owning organization of each of these things, for the kinds that can sit
 * inside one: one query however many ids. What is personal, gone or of another
 * kind is absent.
 */
export async function ownerOrgsOf(
    subject: string,
    subjectIds: readonly string[]
): Promise<Map<string, string>> {
    const read = ORG_READERS[subject as core.CoreGrantSubject];
    const ids = [...new Set(subjectIds)].filter((id) => UUID.test(id));
    const found = new Map<string, string>();
    if (!read || ids.length === 0) return found;
    for (const [id, orgId] of await read(ids)) if (orgId) found.set(id, orgId);
    return found;
}
