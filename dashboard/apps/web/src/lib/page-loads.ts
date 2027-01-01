/**
 * What each service's pages load from other sites, kept from what the edge gathers.
 *
 * The first day of a site is its usual: what is seen then is listed without a word. After
 * that, something new that more than one visitor loaded is told to the owner once. One
 * visitor is not enough, because a browser add-on puts scripts in pages too.
 */

import { z } from "zod";
import { guardUrl } from "@/lib/deploy/router";
import { prisma, type Prisma } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { wafBlockLookupToken } from "@polaris/core/waf";
import { wordsFor } from "@/lib/notifications/notice-words";
import { PAGE_SCRIPTS_PATH, pageLoadSchema, type PageLoad, type PageLoadKind } from "@polaris/core";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long something not seen again stays listed. */
const KEEP_MS = 90 * DAY_MS;
const TIMEOUT_MS = 5_000;
/** The most one service lists, whatever is sent to it. */
const PER_SERVICE_MAX = 500;
const LISTED_MAX = 500;
const TOLD_VISITORS = 2;

/** What this machine's guard holds. Empty when it is down or predates this. */
async function gathered(): Promise<PageLoad[]> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret) return [];
    try {
        const response = await fetch(`${guardUrl()}${PAGE_SCRIPTS_PATH}`, {
            headers: { authorization: `Bearer ${wafBlockLookupToken(secret)}` },
            signal: AbortSignal.timeout(TIMEOUT_MS),
            cache: "no-store"
        });
        const json = response.headers.get("content-type")?.includes("application/json");
        if (!response.ok || !json) return [];
        const loads = z.array(z.unknown()).safeParse(await response.json());
        return (loads.data ?? []).flatMap((load) => pageLoadSchema.safeParse(load).data ?? []);
    } catch {
        return [];
    }
}

/** Take in what the guard saw since the last time, and tell owners what is new. */
export async function collectPageLoads(now = Date.now()): Promise<void> {
    const loads = await gathered();
    if (loads.length === 0) return;
    const domains = await prisma.domain.findMany({
        where: { hostname: { in: [...new Set(loads.map((load) => load.host))] } },
        select: { hostname: true, applicationId: true }
    });
    const serviceOf = new Map(domains.map((row) => [row.hostname.toLowerCase(), row.applicationId]));
    for (const applicationId of new Set(serviceOf.values())) {
        const seen = loads.filter((load) => serviceOf.get(load.host) === applicationId);
        await takeIn(applicationId, seen, now);
    }
    await prisma.pageLoad.deleteMany({ where: { lastSeenAt: { lt: new Date(now - KEEP_MS) } } });
}

const keyOf = (load: { host: string; kind: string; url: string }) =>
    `${load.host} ${load.kind} ${load.url}`;

async function takeIn(applicationId: string, loads: PageLoad[], now: number): Promise<void> {
    const rows = await prisma.pageLoad.findMany({
        where: { applicationId },
        select: {
            id: true,
            host: true,
            kind: true,
            url: true,
            visitors: true,
            firstSeenAt: true,
            lastSeenAt: true,
            knownAt: true,
            toldAt: true
        }
    });
    const held = new Map(rows.map((row) => [keyOf(row), row]));
    /** When each address of the service was first watched. */
    const since = new Map<string, number>();
    for (const row of rows) {
        const first = row.firstSeenAt.getTime();
        since.set(row.host, Math.min(since.get(row.host) ?? first, first));
    }
    const usual = (host: string) => now - (since.get(host) ?? now) < DAY_MS;

    const fresh = loads.filter((load) => !held.has(keyOf(load)));
    const room = Math.max(0, PER_SERVICE_MAX - rows.length);
    if (fresh.length > 0 && room > 0) {
        await prisma.pageLoad.createMany({
            data: fresh.slice(0, room).map((load) => ({
                applicationId,
                host: load.host,
                kind: load.kind,
                url: load.url,
                page: load.page,
                visitors: load.visitors,
                firstSeenAt: new Date(load.first),
                lastSeenAt: new Date(load.last),
                knownAt: usual(load.host) ? new Date(now) : null
            })),
            skipDuplicates: true
        });
    }
    for (const load of loads) {
        const row = held.get(keyOf(load));
        if (!row) continue;
        const visitors = Math.max(row.visitors, load.visitors);
        if (load.last <= row.lastSeenAt.getTime() && visitors === row.visitors) continue;
        await prisma.pageLoad.updateMany({
            where: { id: row.id },
            data: { visitors, lastSeenAt: new Date(Math.max(load.last, row.lastSeenAt.getTime())) }
        });
    }
    await tellWhatIsNew(applicationId, now);
}

async function tellWhatIsNew(applicationId: string, now: number): Promise<void> {
    const where: Prisma.PageLoadWhereInput = {
        applicationId,
        knownAt: null,
        toldAt: null,
        visitors: { gte: TOLD_VISITORS }
    };
    const news = await prisma.pageLoad.findMany({
        where,
        select: { id: true, url: true, host: true, kind: true },
        orderBy: { firstSeenAt: "asc" }
    });
    if (news.length === 0) return;
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: {
            name: true,
            environment: { select: { project: { select: { ownerId: true, orgId: true } } } }
        }
    });
    if (!app) return;
    // Marked first: told once even if telling fails halfway, rather than every half minute.
    const { count } = await prisma.pageLoad.updateMany({
        where: { ...where, id: { in: news.map((row) => row.id) } },
        data: { toldAt: new Date(now) }
    });
    if (count === 0) return;
    const { ownerId, orgId } = app.environment.project;
    const t = await wordsFor(ownerId, "notices");
    await notify({
        userId: ownerId,
        event: "firewall.page-load",
        title: t("pageLoad.title", { service: app.name }),
        body: t("pageLoad.body", { count: news.length, url: news[0]?.url ?? "" }),
        href: `/firewall/protections?scope=application&id=${applicationId}`,
        shelf: { orgId },
        metadata: { applicationId }
    }).catch(() => undefined);
}

export interface PageLoadRow {
    readonly id: string;
    readonly service: string;
    readonly host: string;
    readonly kind: PageLoadKind;
    readonly url: string;
    readonly page: string;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
    /** Nobody has said it belongs there. */
    readonly isNew: boolean;
}

/** What the services in `within` load, the new ones first. */
export async function listPageLoads(within: Prisma.ApplicationWhereInput): Promise<PageLoadRow[]> {
    const rows = await prisma.pageLoad.findMany({
        where: { application: within },
        orderBy: [{ knownAt: { sort: "desc", nulls: "first" } }, { url: "asc" }],
        take: LISTED_MAX,
        select: {
            id: true,
            host: true,
            kind: true,
            url: true,
            page: true,
            knownAt: true,
            firstSeenAt: true,
            lastSeenAt: true,
            application: { select: { name: true } }
        }
    });
    return rows.map(({ application, knownAt, firstSeenAt, lastSeenAt, kind, ...row }) => ({
        ...row,
        kind: kind as PageLoadKind,
        service: application.name,
        firstSeenAt: firstSeenAt.toISOString(),
        lastSeenAt: lastSeenAt.toISOString(),
        isNew: knownAt === null
    }));
}

/** Say that some of them belong there; none named is every one. */
export async function acceptPageLoads(
    within: Prisma.ApplicationWhereInput,
    ids: readonly string[] | null
): Promise<void> {
    await prisma.pageLoad.updateMany({
        where: { application: within, knownAt: null, ...(ids ? { id: { in: [...ids] } } : {}) },
        data: { knownAt: new Date() }
    });
}
