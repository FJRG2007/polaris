/**
 * What the crawlers of language models read on a site. They are not visitors, so they are
 * left out of every other figure; here they are counted on their own, from the edge's log,
 * as sums per day: which one, which page, and whether it was turned away.
 */

import { crawlerFace, crawlerOf, visitDay, type WafCrawlerKind } from "@polaris/core";
import { isPagePath } from "@/lib/analytics-page-request";
import { Prisma, prisma } from "@polaris/db";

/** Pages kept apart per site and day. A crawler can walk addresses without end; past
 *  this the rest of the day is counted under no page. */
const PATHS_PER_DAY = 2000;
/** What a crawler reads that a person does not, and says the most about it. */
const FOR_CRAWLERS = /^\/(?:robots|llms|llms-full|ai)\.txt$|^\/sitemap[\w-]*\.xml$/i;
const LISTED = 20;

export interface CrawlerHit {
    readonly siteId: string;
    readonly at: number;
    readonly agent: string;
    readonly kind: WafCrawlerKind;
    readonly path: string;
    readonly turnedAway: boolean;
}

/** The read a logged request was, or null when no model crawler made it. */
export function crawlerHit(
    siteId: string,
    at: number,
    entry: { readonly method: string; readonly path: string; readonly status: number; readonly userAgent: string | null }
): CrawlerHit | null {
    if (entry.method !== "GET") return null;
    const crawler = crawlerOf(entry.userAgent);
    if (!crawler) return null;
    const path = (entry.path.split(/[?#]/)[0] || "/").slice(0, 500);
    if (!FOR_CRAWLERS.test(path) && !isPagePath(entry.path)) return null;
    const turnedAway = entry.status === 401 || entry.status === 403 || entry.status === 429;
    // Not a read: a page that moved, or was never there.
    if (!turnedAway && (entry.status < 200 || entry.status >= 300)) return null;
    return { siteId, at, agent: crawler.name, kind: crawler.kind, path, turnedAway };
}

/** Add one pass's reads to their days. */
export async function recordCrawlers(hits: readonly CrawlerHit[]): Promise<void> {
    if (hits.length === 0) return;
    const rows = new Map<string, Omit<CrawlerHit, "at" | "turnedAway"> & { day: number; reads: number; blocked: number }>();
    for (const { at, turnedAway, ...hit } of hits) {
        const day = visitDay(at);
        const key = [hit.siteId, day, hit.agent, hit.path].join("\n");
        const row = rows.get(key) ?? { ...hit, day, reads: 0, blocked: 0 };
        if (turnedAway) row.blocked += 1;
        else row.reads += 1;
        rows.set(key, row);
    }
    const sites = new Map<string, typeof rows>();
    for (const [key, row] of rows) {
        const group = `${row.siteId}\n${row.day}`;
        sites.set(group, (sites.get(group) ?? new Map()).set(key, row));
    }
    for (const held of sites.values()) {
        const [first] = held.values();
        const kept = await prisma.analyticsCrawlerDay.count({ where: { siteId: first!.siteId, day: new Date(first!.day) } });
        const writes = kept + held.size > PATHS_PER_DAY ? withoutPaths([...held.values()]) : [...held.values()];
        for (let at = 0; at < writes.length; at += 500)
            await prisma.$executeRaw`
                INSERT INTO "AnalyticsCrawlerDay" ("id", "siteId", "day", "agent", "kind", "path", "reads", "blocked")
                VALUES ${Prisma.join(
                    writes.slice(at, at + 500).map(
                        (row) => Prisma.sql`(gen_random_uuid(), ${row.siteId}::uuid, ${new Date(row.day).toISOString().slice(0, 10)}::text::timestamp,
                            ${row.agent}, ${row.kind}, ${row.path}, ${row.reads}, ${row.blocked})`
                    )
                )}
                ON CONFLICT ("siteId", "day", "agent", "path") DO UPDATE SET
                    "reads" = "AnalyticsCrawlerDay"."reads" + EXCLUDED."reads",
                    "blocked" = "AnalyticsCrawlerDay"."blocked" + EXCLUDED."blocked"`;
    }
}

function withoutPaths<T extends { agent: string; reads: number; blocked: number }>(rows: readonly T[]): T[] {
    const byAgent = new Map<string, T>();
    for (const row of rows) {
        const held = byAgent.get(row.agent);
        if (!held) byAgent.set(row.agent, { ...row, path: "" });
        else byAgent.set(row.agent, { ...held, reads: held.reads + row.reads, blocked: held.blocked + row.blocked });
    }
    return [...byAgent.values()];
}

export interface CrawlersReport {
    readonly crawlers: readonly {
        readonly agent: string;
        readonly label: string;
        readonly owner: string | null;
        readonly kind: string;
        readonly reads: number;
        readonly blocked: number;
        readonly lastDay: string;
    }[];
    readonly pages: readonly { readonly path: string; readonly reads: number; readonly crawlers: number }[];
    /** Reads per UTC day, for the days that had any. */
    readonly days: readonly { readonly day: string; readonly reads: number }[];
}

export async function crawlersReport(window: { readonly siteId: string; readonly from: number; readonly to: number }): Promise<CrawlersReport> {
    // Counted by the day, so a window that starts halfway through one takes it whole.
    const where = { siteId: window.siteId, day: { gte: new Date(visitDay(window.from)), lt: new Date(window.to) } };
    const [agents, pages, days] = await Promise.all([
        prisma.analyticsCrawlerDay.groupBy({
            by: ["agent", "kind"],
            where,
            _sum: { reads: true, blocked: true },
            _max: { day: true },
            orderBy: { _sum: { reads: "desc" } },
            take: 60
        }),
        prisma.analyticsCrawlerDay.groupBy({
            by: ["path"],
            where: { ...where, path: { not: "" }, reads: { gt: 0 } },
            _sum: { reads: true },
            _count: { agent: true },
            orderBy: { _sum: { reads: "desc" } },
            take: LISTED
        }),
        prisma.analyticsCrawlerDay.groupBy({ by: ["day"], where, _sum: { reads: true }, orderBy: { day: "asc" }, take: 400 })
    ]);
    // How many crawlers read each page listed: the rows are per day, so a count of them is not it.
    const readers = pages.length
        ? await prisma.analyticsCrawlerDay.groupBy({ by: ["path", "agent"], where: { ...where, reads: { gt: 0 }, path: { in: pages.map((one) => one.path) } } })
        : [];
    return {
        crawlers: agents.map((one) => ({
            agent: one.agent,
            ...crawlerFace(one.agent),
            kind: one.kind,
            reads: one._sum.reads ?? 0,
            blocked: one._sum.blocked ?? 0,
            lastDay: one._max.day!.toISOString()
        })),
        pages: pages.map((one) => ({
            path: one.path,
            reads: one._sum.reads ?? 0,
            crawlers: readers.filter((reader) => reader.path === one.path).length
        })),
        days: days.map((one) => ({ day: one.day.toISOString(), reads: one._sum.reads ?? 0 }))
    };
}

/** A year of days, as the visits' own totals are kept. */
export async function pruneCrawlers(now: number): Promise<void> {
    await prisma.analyticsCrawlerDay.deleteMany({ where: { day: { lt: new Date(visitDay(now) - 366 * 86_400_000) } } });
}
