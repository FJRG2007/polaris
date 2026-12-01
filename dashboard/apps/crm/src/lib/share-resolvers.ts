/**
 * What only the CRM's code answers about sharing its things: who may hand one
 * out, who owns it, and where it opens. Asked by the dashboard's sharing layer
 * through the extension (`shareResolvers`); the words are the manifest's.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { recordHref } from "../model/related";
import type { AppHostTypes } from "@polaris/app-host";
import { CRM_OBJECTS, hasOrgPermission } from "@polaris/core";

type AppExtension = AppHostTypes["AppExtension"];
type AppShareResolver = Awaited<ReturnType<NonNullable<AppExtension["shareResolvers"]>>>[string];
type Actor = { readonly id: string; readonly isAdmin: boolean };
type Owned = { orgId: string | null; userId: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The table each kind of record lives in, by the name a record's subject id uses. */
const MODELS = { companies: "crmCompany", people: "crmPerson", opportunities: "crmOpportunity" } as const;

type Kind = keyof typeof MODELS;

function isKind(value: string): value is Kind {
    return Object.hasOwn(MODELS, value);
}

interface OwnerDelegate {
    findFirst(args: unknown): Promise<Owned | null>;
    findMany(args: unknown): Promise<{ id: string; userId: string | null; createdById: string | null }[]>;
}

function delegate(kind: Kind): OwnerDelegate {
    return (prisma as unknown as Record<string, OwnerDelegate>)[MODELS[kind]]!;
}

/** "<kind>:<uuid>", split, or null for anything else. */
function recordId(subjectId: string): { kind: Kind; id: string } | null {
    const [kind, id, extra] = subjectId.split(":");
    return kind && id && extra === undefined && isKind(kind) && UUID.test(id) ? { kind, id } : null;
}

/** Whether the actor may change this kind of record on an organization's shelf. */
async function orgEdits(actor: Actor, orgId: string, kinds: readonly string[]): Promise<boolean> {
    const access = await host.crmHost.crmOrgAccess(actor, orgId);
    return Boolean(access && kinds.some((kind) => hasOrgPermission(access.permissions, `crm.${kind}.edit`)));
}

/** Its owner on a personal shelf; on an organization's, a role that edits one of these kinds. */
async function mayHandOut(actor: Actor, row: Owned | null, kinds: readonly string[]): Promise<boolean> {
    if (!row) return false;
    if (row.orgId) return orgEdits(actor, row.orgId, kinds);
    return row.userId === actor.id;
}

const record: AppShareResolver = {
    // Whoever may change a record where it lives may show it to somebody else.
    mayShare: async (actor, subjectId) => {
        const parsed = recordId(subjectId);
        if (!parsed) return false;
        const row = await delegate(parsed.kind).findFirst({
            where: { id: parsed.id, deletedAt: null },
            select: { orgId: true, userId: true }
        });
        return mayHandOut(actor, row, [parsed.kind]);
    },
    // One read per kind present, never one per record.
    owners: async (subjectIds) => {
        const pairs: (readonly [string, string | null])[] = [];
        for (const kind of CRM_OBJECTS) {
            const wanted = subjectIds.flatMap((subjectId) => {
                const parsed = recordId(subjectId);
                return parsed?.kind === kind ? [parsed.id] : [];
            });
            if (wanted.length === 0) continue;
            const rows = await delegate(kind).findMany({
                where: { id: { in: wanted } },
                select: { id: true, userId: true, createdById: true }
            });
            for (const row of rows) pairs.push([`${kind}:${row.id}`, row.userId ?? row.createdById ?? null]);
        }
        return pairs;
    },
    validId: (subjectId) => recordId(subjectId) !== null,
    href: (subjectId) => {
        const parsed = recordId(subjectId);
        return parsed ? recordHref(parsed.kind, parsed.id) : null;
    }
};

const dashboard: AppShareResolver = {
    // Whoever may change dashboards where it lives: its owner on a personal
    // shelf, a role that edits some kind of record on an organization's.
    mayShare: async (actor, subjectId) => {
        if (!UUID.test(subjectId)) return false;
        const row = await prisma.crmDashboard.findFirst({
            where: { id: subjectId },
            select: { orgId: true, userId: true }
        });
        return mayHandOut(actor, row, CRM_OBJECTS);
    },
    owners: async (subjectIds) =>
        (
            await prisma.crmDashboard.findMany({
                where: { id: { in: [...subjectIds] } },
                select: { id: true, userId: true, createdById: true }
            })
        ).map((row) => [row.id, row.userId ?? row.createdById ?? null] as const),
    href: () => "/crm/dashboards"
};

export const crmShareResolvers: Readonly<Record<string, AppShareResolver>> = {
    "crm.record": record,
    "crm.dashboard": dashboard
};
