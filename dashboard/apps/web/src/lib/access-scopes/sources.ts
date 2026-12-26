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

export const SCOPE_SOURCES: Readonly<Record<ScopableApp, ScopeSource>> = { analytics };
