/**
 * The things of each app a limit can name: found by name for the picker, and
 * named again for a limit already written. One entry per app of
 * `SCOPABLE_APPS`; the ids are the ones the app checks `scopeFor` with.
 */

import { prisma } from "@polaris/db";
import type { ScopableApp } from "@polaris/core";

export interface ScopeResource {
    readonly id: string;
    readonly label: string;
}

export interface ScopeSource {
    /** A first page of the things matching `query`. */
    search(query: string): Promise<ScopeResource[]>;
    /** The names of these ids; one that no longer exists is left out. */
    labels(ids: readonly string[]): Promise<ScopeResource[]>;
}

const PAGE = 20;

const APPLICATION = {
    id: true,
    name: true,
    environment: { select: { name: true, project: { select: { name: true } } } }
} as const;

function application(row: {
    id: string;
    name: string;
    environment: { name: string; project: { name: string } } | null;
}): ScopeResource {
    const place = row.environment
        ? `${row.environment.project.name} / ${row.environment.name} / `
        : "";
    return { id: `application:${row.id}`, label: `${place}${row.name}` };
}

// i18n-ignore the product's name
const POLARIS: ScopeResource = { id: "polaris", label: "Polaris" };

const analytics: ScopeSource = {
    async search(query) {
        const matches = { contains: query, mode: "insensitive" as const };
        const [services, external] = await Promise.all([
            prisma.application.findMany({
                where: query
                    ? { OR: [{ name: matches }, { environment: { project: { name: matches } } }] }
                    : {},
                orderBy: { name: "asc" },
                take: PAGE,
                select: APPLICATION
            }),
            prisma.analyticsSite.findMany({
                where: { scopeType: "external", ...(query ? { name: matches } : {}) },
                orderBy: { name: "asc" },
                take: PAGE,
                select: { scopeId: true, name: true }
            })
        ]);
        return [
            ...(POLARIS.label.toLowerCase().includes(query.toLowerCase()) ? [POLARIS] : []),
            ...services.map(application),
            ...external.map((row) => ({ id: `external:${row.scopeId}`, label: row.name }))
        ];
    },
    async labels(ids) {
        const idsOf = (prefix: string) =>
            ids.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
        const [services, external] = await Promise.all([
            prisma.application.findMany({
                where: { id: { in: idsOf("application:") } },
                select: APPLICATION
            }),
            prisma.analyticsSite.findMany({
                where: { scopeType: "external", scopeId: { in: idsOf("external:") } },
                select: { scopeId: true, name: true }
            })
        ]);
        return [
            ...(ids.includes(POLARIS.id) ? [POLARIS] : []),
            ...services.map(application),
            ...external.map((row) => ({ id: `external:${row.scopeId}`, label: row.name }))
        ];
    }
};

const NOTEBOOK = {
    id: true,
    name: true,
    ownerId: true,
    org: { select: { name: true } }
} as const;

/** Notebooks, each with whose it is: two people can name one the same. */
async function notebooks(where: {
    id?: { in: string[] };
    name?: { contains: string; mode: "insensitive" };
}): Promise<ScopeResource[]> {
    const rows = await prisma.noteSpace.findMany({
        where,
        orderBy: { name: "asc" },
        ...(where.id ? {} : { take: PAGE }),
        select: NOTEBOOK
    });
    const owners = await prisma.user.findMany({
        where: { id: { in: rows.filter((row) => !row.org).map((row) => row.ownerId) } },
        select: { id: true, name: true, username: true }
    });
    const named = new Map(owners.map((user) => [user.id, user.name || user.username]));
    return rows.map((row) => {
        const whose = row.org?.name ?? named.get(row.ownerId);
        return { id: row.id, label: whose ? `${row.name} (${whose})` : row.name };
    });
}

const notes: ScopeSource = {
    search: (query) =>
        notebooks(query ? { name: { contains: query, mode: "insensitive" } } : {}),
    labels: (ids) => notebooks({ id: { in: [...ids] } })
};

/** Deploy projects, each with whose it is: two people can name one the same. */
async function projects(where: {
    id?: { in: string[] };
    name?: { contains: string; mode: "insensitive" };
}): Promise<ScopeResource[]> {
    const rows = await prisma.project.findMany({
        where,
        orderBy: { name: "asc" },
        ...(where.id ? {} : { take: PAGE }),
        select: { id: true, name: true, ownerId: true, org: { select: { name: true } } }
    });
    const owners = await prisma.user.findMany({
        where: { id: { in: rows.filter((row) => !row.org).map((row) => row.ownerId) } },
        select: { id: true, name: true, username: true }
    });
    const named = new Map(owners.map((user) => [user.id, user.name || user.username]));
    return rows.map((row) => {
        const whose = row.org?.name ?? named.get(row.ownerId);
        return { id: row.id, label: whose ? `${row.name} (${whose})` : row.name };
    });
}

const deploy: ScopeSource = {
    search: (query) => projects(query ? { name: { contains: query, mode: "insensitive" } } : {}),
    labels: (ids) => projects({ id: { in: [...ids] } })
};

/** Places, each with the organization it belongs to: two can be named alike. */
async function spots(where: {
    id?: { in: string[] };
    name?: { contains: string; mode: "insensitive" };
}): Promise<ScopeResource[]> {
    const rows = await prisma.place.findMany({
        where,
        orderBy: { name: "asc" },
        ...(where.id ? {} : { take: PAGE }),
        select: { id: true, name: true, orgId: true }
    });
    const orgs = await prisma.organization.findMany({
        where: { id: { in: rows.flatMap((row) => (row.orgId ? [row.orgId] : [])) } },
        select: { id: true, name: true }
    });
    const named = new Map(orgs.map((org) => [org.id, org.name]));
    return rows.map((row) => {
        const whose = row.orgId ? named.get(row.orgId) : undefined;
        return { id: row.id, label: whose ? `${row.name} (${whose})` : row.name };
    });
}

const places: ScopeSource = {
    search: (query) => spots(query ? { name: { contains: query, mode: "insensitive" } } : {}),
    labels: (ids) => spots({ id: { in: [...ids] } })
};

export const SCOPE_SOURCES: Readonly<Record<ScopableApp, ScopeSource>> = {
    analytics,
    notes,
    deploy,
    places
};
