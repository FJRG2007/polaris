/**
 * The questions Analytics answers past its overview: filters, the previous
 * period, events and their properties, revenue, funnels, journeys, goals,
 * retention, visits one by one, and the saved reports that name them.
 *
 * Every one of them is aggregated in the database and returns a bounded number
 * of rows - a count per funnel step, the top journeys, a property's top values -
 * never the visits themselves. The overview's per-visit read is capped and only
 * spans a month; these run over the same window without loading it.
 *
 * Raw SQL where Prisma cannot say it (window functions, JSON properties,
 * per-step joins), always through `Prisma.sql` so every value is a bound
 * parameter. The only text spliced in is a column or alias name taken from a
 * fixed table in this file.
 */

import * as core from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";

/** Rows any list here may return. */
const LIST_CAP = 100;

// --- filters ------------------------------------------------------------------

/** The session column behind each filter that lives on the visit. */
const SESSION_COLUMN: Readonly<Record<Exclude<core.VisitFilterDimension, "path" | "event">, string>> = {
    referrer: "referrerSource",
    channel: "referrerKind",
    campaign: "campaign",
    medium: "medium",
    term: "term",
    content: "content",
    browser: "browser",
    browserVersion: "browserVersion",
    os: "os",
    osVersion: "osVersion",
    device: "device",
    country: "country",
    language: "language",
    screen: "screen",
    ip: "ip",
    distinctId: "distinctId"
};

/** A year, as the comparison steps back: 52 weeks, so a Monday is compared with a Monday. */
const YEAR_MS = 364 * 86_400_000;

/** What the referrer breakdown calls a visit with no referrer. */
const DIRECT = "Direct";

/** The same filters, as a Prisma condition on a session. */
export function sessionWhere(filters: readonly core.VisitFilter[]): Prisma.AnalyticsSessionWhereInput {
    const all = filters.map((filter): Prisma.AnalyticsSessionWhereInput => {
        let match: Prisma.AnalyticsSessionWhereInput;
        const test = filter.contains ? { contains: filter.value, mode: "insensitive" as const } : filter.value;
        if (filter.dimension === "path") match = { events: { some: { kind: "pageview", path: test } } };
        else if (filter.dimension === "event") match = { events: { some: { kind: "event", name: test } } };
        else if (filter.dimension === "referrer" && filter.value === DIRECT && !filter.contains) match = { referrerSource: null };
        else match = { [SESSION_COLUMN[filter.dimension]]: test };
        if (!filter.negate) return match;
        // Not "the column is something else": a visit with no country is not a
        // visit from Spain either, and NOT (x = y) drops every null.
        if (filter.dimension === "path" || filter.dimension === "event") return { NOT: match };
        return { OR: [{ NOT: match }, { [SESSION_COLUMN[filter.dimension]]: null }] };
    });
    return all.length ? { AND: all } : {};
}

/** The same filters, as SQL on a session aliased `s`. */
function sessionSql(filters: readonly core.VisitFilter[]): Prisma.Sql {
    if (filters.length === 0) return Prisma.empty;
    const parts = filters.map((filter) => {
        const like = `%${likePrefix(filter.value)}`;
        if (filter.dimension === "path" || filter.dimension === "event") {
            const field = Prisma.raw(filter.dimension === "path" ? "x.kind = 'pageview' AND x.path" : "x.kind = 'event' AND x.name");
            const test = filter.contains ? Prisma.sql`${field} ILIKE ${like}` : Prisma.sql`${field} = ${filter.value}`;
            const exists = Prisma.sql`EXISTS (SELECT 1 FROM "AnalyticsEvent" x WHERE x."sessionId" = s.id AND ${test})`;
            return filter.negate ? Prisma.sql`NOT ${exists}` : exists;
        }
        const column = Prisma.raw(`s."${SESSION_COLUMN[filter.dimension]}"`);
        if (filter.contains)
            return filter.negate
                ? Prisma.sql`(${column} IS NULL OR ${column} NOT ILIKE ${like})`
                : Prisma.sql`${column} ILIKE ${like}`;
        if (filter.dimension === "referrer" && filter.value === DIRECT)
            return filter.negate ? Prisma.sql`${column} IS NOT NULL` : Prisma.sql`${column} IS NULL`;
        return filter.negate
            ? Prisma.sql`${column} IS DISTINCT FROM ${filter.value}`
            : Prisma.sql`${column} = ${filter.value}`;
    });
    return Prisma.sql` AND ${Prisma.join(parts, " AND ")}`;
}

export interface ReportWindow {
    readonly siteId: string;
    readonly from: number;
    readonly to: number;
    readonly filters: readonly core.VisitFilter[];
}

/** The window's events, as a CTE named `ev`, narrowed by the filters. */
function eventsCte(window: ReportWindow): Prisma.Sql {
    const join = window.filters.length
        ? Prisma.sql`JOIN "AnalyticsSession" s ON s.id = e."sessionId"`
        : Prisma.empty;
    return Prisma.sql`ev AS (
        SELECT e."sessionId", e.at, e.kind, e.name, e.path, e.props
        FROM "AnalyticsEvent" e ${join}
        WHERE e."siteId" = ${window.siteId}::uuid AND e.kind <> 'resource'
          AND e.at >= ${new Date(window.from)} AND e.at < ${new Date(window.to)}${sessionSql(window.filters)}
    )`;
}

/** `%`, `_` and `\` are LIKE's own; everything else is the visitor's path. */
function likePrefix(value: string): string {
    return `${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** A funnel step or a goal, as SQL on an event aliased `alias`. */
function matchSql(match: core.VisitMatch, alias: string): Prisma.Sql {
    const a = Prisma.raw(alias);
    if (match.type === "event") return Prisma.sql`(${a}.kind = 'event' AND ${a}.name = ${match.value})`;
    if (match.value.endsWith("*"))
        return Prisma.sql`(${a}.kind = 'pageview' AND ${a}.path LIKE ${likePrefix(match.value.slice(0, -1))})`;
    return Prisma.sql`(${a}.kind = 'pageview' AND ${a}.path = ${match.value})`;
}

// --- previous period ------------------------------------------------------------

export interface PeriodTotals {
    readonly visitors: number;
    readonly views: number;
    readonly bounceRate: number | null;
    readonly avgVisitSec: number | null;
}

/**
 * The same totals over the window before this one, so every card can say
 * whether it went up. From the visits when the window is short enough to still
 * have them, from the daily totals otherwise - which cannot be filtered, so a
 * filtered long window has no comparison rather than a wrong one.
 *
 * `year` compares with the same window a year earlier instead of the one just
 * before. A year back is always past the raw retention, so it reads the daily
 * totals whatever the window's own source is.
 */
export async function previousPeriod(
    window: ReportWindow,
    source: "raw" | "daily",
    compare: core.VisitCompare = "previous"
): Promise<PeriodTotals | null> {
    const span = window.to - window.from;
    const back = compare === "year" ? YEAR_MS : span;
    const from = new Date(window.from - back);
    const to = new Date(window.to - back);
    if (compare === "year") source = "daily";
    if (source === "daily") {
        if (window.filters.length) return null;
        const sum = await prisma.analyticsDay.aggregate({
            where: { siteId: window.siteId, dimension: "total", day: { gte: from, lt: to } },
            _sum: { visitors: true, views: true, bounces: true, durationSec: true, measured: true }
        });
        const visitors = sum._sum.visitors ?? 0;
        const measured = sum._sum.measured ?? 0;
        return {
            visitors,
            views: sum._sum.views ?? 0,
            bounceRate: visitors > 0 ? (sum._sum.bounces ?? 0) / visitors : null,
            avgVisitSec: measured > 0 ? Math.round((sum._sum.durationSec ?? 0) / measured) : null
        };
    }
    const rows = await prisma.$queryRaw<
        { visitors: number; bounces: number; views: number }[]
    >(Prisma.sql`
        SELECT count(*)::int AS visitors,
               count(*) FILTER (WHERE s.views <= 1)::int AS bounces,
               coalesce(sum(s.views), 0)::int AS views
        FROM "AnalyticsSession" s
        WHERE s."siteId" = ${window.siteId}::uuid
          AND s."lastSeenAt" >= ${from} AND s."startedAt" < ${to}${sessionSql(window.filters)}
    `);
    // Active time: the gaps between a session's hits that stay inside a visit.
    const active = await prisma.$queryRaw<{ duration: number; measured: number }[]>(Prisma.sql`
        SELECT coalesce(sum(d), 0)::float8 AS duration, count(*) FILTER (WHERE d > 0)::int AS measured
        FROM (
            SELECT sum(g.gap) FILTER (WHERE g.gap > 0 AND g.gap <= ${ACTIVE_GAP_SECONDS}) AS d
            FROM (
                SELECT h."sessionId",
                       extract(epoch FROM (h.at - lag(h.at) OVER (PARTITION BY h."sessionId" ORDER BY h.at))) AS gap
                FROM (
                    SELECT e."sessionId", e.at
                    FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s.id = e."sessionId"
                    WHERE e."siteId" = ${window.siteId}::uuid AND e.kind <> 'resource' AND e.at >= ${from} AND e.at < ${to}${sessionSql(window.filters)}
                    UNION ALL
                    SELECT s.id, s."lastSeenAt" FROM "AnalyticsSession" s
                    WHERE s."siteId" = ${window.siteId}::uuid AND s."lastSeenAt" >= ${from} AND s."startedAt" < ${to}${sessionSql(window.filters)}
                ) h
            ) g GROUP BY g."sessionId"
        ) x
    `);
    const row = rows[0] && { ...rows[0], duration: active[0]?.duration ?? 0, measured: active[0]?.measured ?? 0 };
    if (!row) return { visitors: 0, views: 0, bounceRate: null, avgVisitSec: null };
    return {
        visitors: row.visitors,
        views: row.views,
        bounceRate: row.visitors > 0 ? row.bounces / row.visitors : null,
        avgVisitSec: row.measured > 0 ? Math.round(row.duration / row.measured) : null
    };
}

// --- events and their properties ---------------------------------------------------

export interface EventNameRow {
    readonly name: string;
    readonly events: number;
    readonly visitors: number;
}

export async function eventNames(window: ReportWindow): Promise<EventNameRow[]> {
    return prisma.$queryRaw<EventNameRow[]>(Prisma.sql`
        WITH ${eventsCte(window)}
        SELECT name, count(*)::int AS events, count(DISTINCT "sessionId")::int AS visitors
        FROM ev WHERE kind = 'event' AND name IS NOT NULL
        GROUP BY name ORDER BY events DESC, name ASC LIMIT ${LIST_CAP}
    `);
}

export interface EventPropertyRow {
    readonly key: string;
    readonly value: string;
    readonly events: number;
}

/** One event's properties, every key with its most common values. */
export async function eventProperties(window: ReportWindow, name: string): Promise<EventPropertyRow[]> {
    return prisma.$queryRaw<EventPropertyRow[]>(Prisma.sql`
        WITH ${eventsCte(window)}
        SELECT kv.key AS key, kv.value AS value, count(*)::int AS events
        FROM ev, jsonb_each_text(ev.props::jsonb) AS kv
        WHERE ev.kind = 'event' AND ev.name = ${name} AND ev.props IS NOT NULL
        GROUP BY kv.key, kv.value ORDER BY events DESC, key ASC LIMIT ${LIST_CAP * 3}
    `);
}

// --- revenue -------------------------------------------------------------------

export interface RevenueRow {
    readonly currency: string;
    /** As a decimal string: money is not summed in floating point. */
    readonly total: string;
    readonly events: number;
    readonly visitors: number;
}

export interface RevenueReport {
    readonly totals: readonly RevenueRow[];
    readonly byEvent: readonly (RevenueRow & { readonly name: string })[];
}

/**
 * Revenue, from events that carry a numeric `revenue` property and, ideally, a
 * `currency` one - the convention Umami's tracker uses, so a page instrumented
 * for it reports here unchanged. Amounts in different currencies are never
 * added together.
 */
export async function revenue(window: ReportWindow): Promise<RevenueReport> {
    const paid = Prisma.raw("kind = 'event' AND props IS NOT NULL AND jsonb_typeof(props::jsonb -> 'revenue') = 'number'");
    const currency = Prisma.raw("upper(coalesce(props::jsonb ->> 'currency', ''))");
    const [totals, byEvent] = await Promise.all([
        prisma.$queryRaw<RevenueRow[]>(Prisma.sql`
            WITH ${eventsCte(window)}
            SELECT ${currency} AS currency, sum((props::jsonb ->> 'revenue')::numeric)::text AS total,
                   count(*)::int AS events, count(DISTINCT "sessionId")::int AS visitors
            FROM ev WHERE ${paid} GROUP BY 1 ORDER BY events DESC LIMIT 20
        `),
        prisma.$queryRaw<(RevenueRow & { name: string })[]>(Prisma.sql`
            WITH ${eventsCte(window)}
            SELECT coalesce(name, '') AS name, ${currency} AS currency,
                   sum((props::jsonb ->> 'revenue')::numeric)::text AS total,
                   count(*)::int AS events, count(DISTINCT "sessionId")::int AS visitors
            FROM ev WHERE ${paid} GROUP BY 1, 2 ORDER BY events DESC LIMIT ${LIST_CAP / 2}
        `)
    ]);
    return { totals, byEvent };
}

// --- web vitals ----------------------------------------------------------------

/** The 75th percentile of each metric, and how many pages measured it. */
export interface VitalsRow {
    readonly samples: number;
    readonly lcp: number | null;
    readonly inp: number | null;
    readonly cls: number | null;
    readonly fcp: number | null;
    readonly ttfb: number | null;
}

export interface VitalsReport {
    readonly overall: VitalsRow;
    /** The most-measured pages, each with its own percentiles. */
    readonly pages: readonly (VitalsRow & { readonly path: string })[];
    /** The window is longer than the per-visit rows answer for; nothing was read. */
    readonly unavailable: boolean;
}

/** Pages listed in the vitals report. */
const VITALS_PAGES = 25;

const p75 = (column: string) =>
    Prisma.raw(`percentile_cont(0.75) WITHIN GROUP (ORDER BY v."${column}") FILTER (WHERE v."${column}" IS NOT NULL)`);

/**
 * Core Web Vitals at the 75th percentile - the percentile Google's thresholds
 * are defined on - over the window, then per page. Read from the per-visit rows
 * only: the daily rollup does not carry them, so a window past `RAW_MAX_MS`
 * reports `unavailable` instead of a figure from part of it.
 */
export async function vitals(window: ReportWindow): Promise<VitalsReport> {
    const empty: VitalsRow = { samples: 0, lcp: null, inp: null, cls: null, fcp: null, ttfb: null };
    if (window.to - window.from > RAW_MAX_MS) return { overall: empty, pages: [], unavailable: true };
    const join = window.filters.length ? Prisma.sql`JOIN "AnalyticsSession" s ON s.id = v."sessionId"` : Prisma.empty;
    const where = Prisma.sql`v."siteId" = ${window.siteId}::uuid
        AND v.at >= ${new Date(window.from)} AND v.at < ${new Date(window.to)}${sessionSql(window.filters)}`;
    const columns = Prisma.sql`count(*)::int AS samples, ${p75("lcp")} AS lcp, ${p75("inp")} AS inp,
        ${p75("cls")} AS cls, ${p75("fcp")} AS fcp, ${p75("ttfb")} AS ttfb`;
    const [overall, pages] = await Promise.all([
        prisma.$queryRaw<VitalsRow[]>(Prisma.sql`SELECT ${columns} FROM "AnalyticsVital" v ${join} WHERE ${where}`),
        prisma.$queryRaw<(VitalsRow & { path: string })[]>(Prisma.sql`
            SELECT v.path AS path, ${columns} FROM "AnalyticsVital" v ${join} WHERE ${where}
            GROUP BY v.path ORDER BY samples DESC, v.path ASC LIMIT ${VITALS_PAGES}
        `)
    ]);
    return { overall: toVitalsRow(overall[0]) ?? empty, pages: pages.map((row) => ({ path: row.path, ...toVitalsRow(row)! })), unavailable: false };
}

// --- peak hours ----------------------------------------------------------------

export interface PeakHoursReport {
    /** ISO weekday (1 Monday .. 7 Sunday) and hour in `timeZone`; empty cells are left out. */
    readonly cells: readonly { day: number; hour: number; visitors: number }[];
    readonly timeZone: string;
    /** Past the raw window, where only daily totals remain and hours are gone. */
    readonly unavailable: boolean;
}

/** Whether Intl knows the zone, so a typed value never reaches the query unchecked. */
export function isTimeZone(value: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

/**
 * Visits by the weekday and hour they started in, in the reader's zone. At most
 * 168 rows come back whatever the traffic. The zone is a bound parameter; one
 * Postgres does not know falls back to UTC rather than failing the card.
 */
export async function peakHours(window: ReportWindow, timeZone: string): Promise<PeakHoursReport> {
    if (window.to - window.from > RAW_MAX_MS) return { cells: [], timeZone, unavailable: true };
    const run = (zone: string) =>
        prisma.$queryRaw<{ day: number; hour: number; visitors: number }[]>(Prisma.sql`
            SELECT extract(isodow FROM (s."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${zone})::int AS day,
                   extract(hour FROM (s."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${zone})::int AS hour,
                   count(*)::int AS visitors
            FROM "AnalyticsSession" s
            WHERE s."siteId" = ${window.siteId}::uuid
              AND s."startedAt" >= ${new Date(window.from)} AND s."startedAt" < ${new Date(window.to)}${sessionSql(window.filters)}
            GROUP BY 1, 2
        `);
    const zone = isTimeZone(timeZone) ? timeZone : "UTC";
    try {
        return { cells: await run(zone), timeZone: zone, unavailable: false };
    } catch {
        return { cells: await run("UTC"), timeZone: "UTC", unavailable: false };
    }
}

export interface EngagementRow {
    readonly path: string;
    /** Views of the page that sent a leave beat. */
    readonly measured: number;
    readonly avgScroll: number | null;
    /** Share of measured views that scrolled at least 75%. */
    readonly deepShare: number | null;
    readonly avgEngagedMs: number | null;
}

export interface EngagementReport {
    readonly pages: readonly EngagementRow[];
    readonly unavailable: boolean;
}

/** Pages listed in the engagement report. */
const ENGAGEMENT_PAGES = 20;

/**
 * Scroll depth and time on page, per page (Pulse's scroll depth and page time
 * columns), at most 20 pages by measured views. Up to `RAW_MAX_MS` from the
 * per-view rows; past it from the daily rollup's path rows, which carry the sums
 * but not the visit's dimensions, so a filtered long window reports `unavailable`.
 */
export async function engagement(window: ReportWindow): Promise<EngagementReport> {
    if (window.to - window.from > RAW_MAX_MS) {
        if (window.filters.length) return { pages: [], unavailable: true };
        return { pages: await engagementFromDays(window), unavailable: false };
    }
    const join = window.filters.length ? Prisma.sql`JOIN "AnalyticsSession" s ON s.id = e."sessionId"` : Prisma.empty;
    const rows = await prisma.$queryRaw<
        { path: string; measured: number; avgScroll: number | null; deep: number; avgEngagedMs: number | null }[]
    >(Prisma.sql`
        SELECT e.path AS path,
               count(*)::int AS measured,
               avg(e."scrollPct")::float AS "avgScroll",
               (count(*) FILTER (WHERE e."scrollPct" >= 75))::int AS deep,
               avg(e."engagedMs")::float AS "avgEngagedMs"
        FROM "AnalyticsEvent" e ${join}
        WHERE e."siteId" = ${window.siteId}::uuid AND e.kind = 'pageview'
          AND e.at >= ${new Date(window.from)} AND e.at < ${new Date(window.to)}
          AND (e."scrollPct" IS NOT NULL OR e."engagedMs" IS NOT NULL)${sessionSql(window.filters)}
        GROUP BY e.path
        ORDER BY measured DESC, e.path ASC
        LIMIT ${ENGAGEMENT_PAGES}
    `);
    return {
        unavailable: false,
        pages: rows.map((row) => ({
            path: row.path,
            measured: Number(row.measured) || 0,
            avgScroll: row.avgScroll === null ? null : Math.round(Number(row.avgScroll)),
            deepShare: Number(row.measured) > 0 ? Number(row.deep) / Number(row.measured) : null,
            avgEngagedMs: row.avgEngagedMs === null ? null : Math.round(Number(row.avgEngagedMs))
        }))
    };
}

/** The long-window engagement report, summed from the rollup's path rows. */
async function engagementFromDays(window: ReportWindow): Promise<EngagementRow[]> {
    const rows = await prisma.analyticsDay.groupBy({
        by: ["value"],
        where: {
            siteId: window.siteId,
            dimension: "path",
            day: { gte: new Date(window.from - (window.from % 86_400_000)), lt: new Date(window.to) },
            engagedViews: { gt: 0 }
        },
        _sum: { engagedViews: true, scrollSum: true, scrollViews: true, deepViews: true, engagedMsSum: true, timedViews: true },
        orderBy: [{ _sum: { engagedViews: "desc" } }, { value: "asc" }],
        take: ENGAGEMENT_PAGES
    });
    return rows.map((row) => {
        const sum = row._sum;
        const measured = sum.engagedViews ?? 0;
        const scrollViews = sum.scrollViews ?? 0;
        const timedViews = sum.timedViews ?? 0;
        return {
            path: row.value,
            measured,
            avgScroll: scrollViews > 0 ? Math.round((sum.scrollSum ?? 0) / scrollViews) : null,
            deepShare: measured > 0 ? (sum.deepViews ?? 0) / measured : null,
            avgEngagedMs: timedViews > 0 ? Math.round((sum.engagedMsSum ?? 0) / timedViews) : null
        };
    });
}

/** Postgres hands percentiles back as doubles and counts as ints; keep both as numbers. */
function toVitalsRow(row: VitalsRow | undefined): VitalsRow | null {
    if (!row) return null;
    const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
    return { samples: Number(row.samples) || 0, lcp: num(row.lcp), inp: num(row.inp), cls: num(row.cls), fcp: num(row.fcp), ttfb: num(row.ttfb) };
}

// --- funnels -------------------------------------------------------------------

export interface FunnelStep {
    readonly step: core.VisitMatch;
    readonly visitors: number;
}

/**
 * How many visits reached each step, in order, within the window from their
 * first step. Each step is a CTE joined to the one before it, so the database
 * returns one count per step and never the sessions.
 */
export async function funnel(window: ReportWindow, definition: core.FunnelDefinition): Promise<FunnelStep[]> {
    const steps = definition.steps;
    const ctes: Prisma.Sql[] = [eventsCte(window)];
    ctes.push(Prisma.sql`f0 AS (
        SELECT e."sessionId", min(e.at) AS t0, min(e.at) AS t FROM ev e WHERE ${matchSql(steps[0]!, "e")} GROUP BY 1
    )`);
    for (let index = 1; index < steps.length; index++) {
        const name = Prisma.raw(`f${index}`);
        const previous = Prisma.raw(`f${index - 1}`);
        ctes.push(Prisma.sql`${name} AS (
            SELECT p."sessionId", p.t0, min(e.at) AS t
            FROM ${previous} p JOIN ev e ON e."sessionId" = p."sessionId"
                AND e.at > p.t AND e.at <= p.t0 + make_interval(mins => ${definition.windowMinutes})
            WHERE ${matchSql(steps[index]!, "e")}
            GROUP BY 1, 2
        )`);
    }
    const counts = steps.map(
        (_, index) => Prisma.sql`(SELECT count(*) FROM ${Prisma.raw(`f${index}`)})::int AS ${Prisma.raw(`c${index}`)}`
    );
    const rows = await prisma.$queryRaw<Record<string, number>[]>(
        Prisma.sql`WITH ${Prisma.join(ctes, ", ")} SELECT ${Prisma.join(counts, ", ")}`
    );
    const row = rows[0] ?? {};
    return steps.map((step, index) => ({ step, visitors: Number(row[`c${index}`] ?? 0) }));
}

// --- journeys ------------------------------------------------------------------

export interface JourneyRow {
    readonly paths: readonly string[];
    readonly visits: number;
}

/**
 * The most common sequences of pages, as they were read: a reload or a route
 * that replaced itself is one page, not two.
 */
export async function journeys(window: ReportWindow, definition: core.JourneyDefinition): Promise<JourneyRow[]> {
    const start = definition.start ? Prisma.sql`WHERE p[1] = ${definition.start}` : Prisma.empty;
    return prisma.$queryRaw<JourneyRow[]>(Prisma.sql`
        WITH ${eventsCte(window)},
        d AS (
            SELECT "sessionId", at, path, lag(path) OVER (PARTITION BY "sessionId" ORDER BY at) AS prev
            FROM ev WHERE kind = 'pageview'
        ),
        v AS (
            SELECT "sessionId", path, row_number() OVER (PARTITION BY "sessionId" ORDER BY at) AS n
            FROM d WHERE prev IS DISTINCT FROM path
        ),
        j AS (
            SELECT "sessionId", array_agg(path ORDER BY n) AS p FROM v WHERE n <= ${definition.steps} GROUP BY 1
        )
        SELECT p AS paths, count(*)::int AS visits FROM j ${start}
        GROUP BY p ORDER BY visits DESC LIMIT 25
    `);
}

// --- goals ---------------------------------------------------------------------

export interface GoalResult {
    readonly id: string;
    readonly visitors: number;
    readonly events: number;
}

/** Every goal at once, as one pass over the window. */
export async function goals(
    window: ReportWindow,
    list: readonly { id: string; goal: core.GoalDefinition }[]
): Promise<{ total: number; results: GoalResult[] }> {
    const bounded = list.slice(0, 25);
    const columns = bounded.flatMap((entry, index) => [
        Prisma.sql`count(DISTINCT e."sessionId") FILTER (WHERE ${matchSql(entry.goal, "e")})::int AS ${Prisma.raw(`v${index}`)}`,
        Prisma.sql`count(*) FILTER (WHERE ${matchSql(entry.goal, "e")})::int AS ${Prisma.raw(`n${index}`)}`
    ]);
    const rows = await prisma.$queryRaw<Record<string, number>[]>(Prisma.sql`
        WITH ${eventsCte(window)}
        SELECT ${Prisma.join([Prisma.sql`count(DISTINCT e."sessionId")::int AS total`, ...columns], ", ")} FROM ev e
    `);
    const row = rows[0] ?? {};
    return {
        total: Number(row.total ?? 0),
        results: bounded.map((entry, index) => ({
            id: entry.id,
            visitors: Number(row[`v${index}`] ?? 0),
            events: Number(row[`n${index}`] ?? 0)
        }))
    };
}

// --- experiments ---------------------------------------------------------------

export interface ExperimentCounts {
    readonly counts: core.VariantCount[];
    /** People who were shown more than one version, left out of every count. */
    readonly mixed: number;
}

/**
 * Who was shown each version and went on to reach the goal. A person is their
 * profile when the site knows them, so coming back on another day is not a
 * second person, and their visit otherwise. Only what they did after being shown
 * the version counts for it.
 */
export async function experiment(
    window: ReportWindow,
    definition: core.ExperimentDefinition
): Promise<ExperimentCounts> {
    const rows = await prisma.$queryRaw<
        { variant: string | null; people: number; reached: number }[]
    >(Prisma.sql`
        WITH ${eventsCte(window)},
        act AS (
            SELECT ev.*, coalesce(v."visitorId"::text, ev."sessionId") AS who
            FROM ev JOIN "AnalyticsSession" v ON v.id = ev."sessionId"
        ),
        shown AS (
            SELECT who, min(at) AS at, min(props::jsonb ->> 'variant') AS variant,
                   count(DISTINCT props::jsonb ->> 'variant')::int AS versions
            FROM act
            WHERE kind = 'event' AND name = ${core.EXPERIMENT_EVENT} AND props IS NOT NULL
              AND props::jsonb ->> 'experiment' = ${definition.key}
              AND props::jsonb ->> 'variant' <> ''
            GROUP BY who
        ),
        won AS (
            SELECT DISTINCT e.who FROM act e JOIN shown ON shown.who = e.who AND e.at >= shown.at
            WHERE ${matchSql(definition.goal, "e")}
        )
        SELECT CASE WHEN shown.versions = 1 THEN shown.variant END AS variant,
               count(*)::int AS people, count(won.who)::int AS reached
        FROM shown LEFT JOIN won ON won.who = shown.who
        GROUP BY 1 ORDER BY 1 NULLS FIRST LIMIT ${core.MAX_EXPERIMENT_VARIANTS + 1}
    `);
    return {
        counts: rows
            .filter((row): row is core.VariantCount => row.variant !== null)
            .slice(0, core.MAX_EXPERIMENT_VARIANTS),
        mixed: rows.find((row) => row.variant === null)?.people ?? 0
    };
}

// --- retention -----------------------------------------------------------------

export interface RetentionCell {
    /** Epoch ms of the cohort's UTC day. */
    readonly cohort: number;
    /** Days after the cohort's first. */
    readonly offset: number;
    readonly visitors: number;
}

/** Longest window a retention grid is drawn over: a cohort per day, a column per day. */
export const RETENTION_MAX_DAYS = 31;

/**
 * Who came back, by the day they first came.
 *
 * Over identified visitors only. A visit's own id rotates with the daily salt
 * on purpose (see analytics-service), so the only thing that can join Monday to
 * Tuesday is the id the site itself sends with `polaris.identify()`.
 */
export async function retention(window: ReportWindow): Promise<RetentionCell[]> {
    const from = new Date(Math.max(window.from, window.to - RETENTION_MAX_DAYS * 86_400_000));
    const rows = await prisma.$queryRaw<{ cohort: Date; offset: number; visitors: number }[]>(Prisma.sql`
        WITH u AS (
            SELECT s."distinctId" AS d, date_trunc('day', s."startedAt") AS day
            FROM "AnalyticsSession" s
            WHERE s."siteId" = ${window.siteId}::uuid AND s."distinctId" IS NOT NULL
              AND s."startedAt" >= ${from} AND s."startedAt" < ${new Date(window.to)}${sessionSql(window.filters)}
            GROUP BY 1, 2
        ),
        f AS (SELECT d, min(day) AS c FROM u GROUP BY d)
        SELECT f.c AS cohort, (extract(epoch FROM (u.day - f.c)) / 86400)::int AS "offset",
               count(DISTINCT u.d)::int AS visitors
        FROM u JOIN f ON f.d = u.d
        GROUP BY 1, 2 ORDER BY 1, 2
        LIMIT ${RETENTION_MAX_DAYS * RETENTION_MAX_DAYS}
    `);
    return rows.map((row) => ({ cohort: new Date(row.cohort).getTime(), offset: row.offset, visitors: row.visitors }));
}

// --- visits, one by one -----------------------------------------------------------

/** The most of one session's activity a profile draws. */
const JOURNEY_CAP = 500;

/**
 * How long a session may sit idle before its next hit starts a new visit: the
 * half hour every analytics tool settled on (Umami, Google Analytics, Matomo).
 */
export const VISIT_GAP_MS = 30 * 60 * 1000;

/** The same gap, as SQL. A constant, so it is spliced rather than bound. */
/** The same gap, in seconds, for the active-time sum. */
const ACTIVE_GAP_SECONDS = core.ACTIVE_GAP_MS / 1000;

const visitGapSql = () => Prisma.raw("interval '30 minutes'");

/** Which visit each hit belongs to, from hit times in ascending order. */
export function visitIndexes(times: readonly number[]): number[] {
    let visit = 0;
    return times.map((at, index) => {
        if (index > 0 && at - times[index - 1]! > VISIT_GAP_MS) visit += 1;
        return visit;
    });
}

/** One visit, in full: what it was, and everything it did in order. */
export async function sessionJourney(siteId: string, sessionId: string) {
    const session = await prisma.analyticsSession.findFirst({ where: { id: sessionId, siteId } });
    if (!session) return null;
    const [events, counts, linked] = await Promise.all([
        prisma.analyticsEvent.findMany({
            where: { siteId, sessionId, kind: { not: "resource" } },
            orderBy: { at: "asc" },
            take: JOURNEY_CAP,
            select: { at: true, kind: true, name: true, path: true, rawPath: true, props: true }
        }),
        sessionCounts([sessionId]),
        session.distinctId
            ? prisma.analyticsSession.count({ where: { siteId, distinctId: session.distinctId } })
            : Promise.resolve(0)
    ]);
    const visits = visitIndexes(events.map((event) => event.at.getTime()));
    const count = counts.get(sessionId);
    return {
        visitCount: count?.visits ?? Math.max(1, (visits[visits.length - 1] ?? 0) + 1),
        pageviews: count?.views ?? session.views,
        eventCount: count?.events ?? 0,
        /** Active time, as everywhere else in Analytics (see `core.activeSeconds`). */
        durationSec: core.activeSeconds(
            events.map((event) => event.at.getTime()),
            session.lastSeenAt.getTime()
        ),
        /** Sessions on this site sharing the distinct id, this one included. */
        linkedSessions: linked,
        /** The activity was cut at `JOURNEY_CAP`. */
        truncated: (count ? count.views + count.events : 0) > events.length,
        id: session.id,
        ip: session.ip,
        browser: session.browser,
        os: session.os,
        device: session.device,
        country: session.country,
        city: session.city || null,
        region: session.region || null,
        language: session.language,
        screen: session.screen,
        referrerKind: session.referrerKind,
        referrerSource: session.referrerSource,
        campaign: session.campaign,
        medium: session.medium,
        term: session.term,
        content: session.content,
        browserVersion: session.browserVersion,
        osVersion: session.osVersion,
        distinctId: session.distinctId,
        visitorId: session.visitorId,
        deviceBrand: session.deviceBrand,
        deviceModel: session.deviceModel,
        viewport: session.viewport,
        data: parseProps(session.data),
        views: session.views,
        startedAt: session.startedAt.toISOString(),
        lastSeenAt: session.lastSeenAt.toISOString(),
        events: events.map((event, index) => ({
            at: event.at.toISOString(),
            visit: visits[index] ?? 0,
            kind: event.kind === "event" ? ("event" as const) : ("pageview" as const),
            name: event.name,
            path: event.rawPath ?? event.path,
            props: parseProps(event.props)
        }))
    };
}

/** Stored properties back as a flat record; anything else as none. */
export function parseProps(raw: string | null): Record<string, string | number | boolean> | null {
    if (!raw) return null;
    try {
        const parsed = core.visitPropsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

// --- the sessions screen ------------------------------------------------------------

/** Ranges past this read the daily totals, as `readAnalytics` does. */
const RAW_MAX_MS = 31 * 86_400_000;

/** Rows per page of the session list. */
export const SESSION_PAGE = 50;

interface SessionCount {
    readonly visits: number;
    readonly views: number;
    readonly events: number;
    readonly lastPath: string | null;
}

/** Visits, pageviews, events and the last page of a page of sessions, in one read. */
async function sessionCounts(ids: readonly string[]): Promise<Map<string, SessionCount>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.$queryRaw<
        { sessionId: string; visits: number; views: number; events: number; lastPath: string | null }[]
    >(Prisma.sql`
        SELECT g."sessionId",
               count(*) FILTER (WHERE g.gap IS NULL OR g.gap > ${visitGapSql()})::int AS visits,
               count(*) FILTER (WHERE g.kind = 'pageview')::int AS views,
               count(*) FILTER (WHERE g.kind = 'event')::int AS events,
               (array_agg(g.path ORDER BY g.at DESC) FILTER (WHERE g.kind = 'pageview'))[1] AS "lastPath"
        FROM (
            SELECT e."sessionId", e.kind, e.path, e.at,
                   e.at - lag(e.at) OVER (PARTITION BY e."sessionId" ORDER BY e.at) AS gap
            FROM "AnalyticsEvent" e
            WHERE e."sessionId" IN (${Prisma.join([...ids])}) AND e.kind <> 'resource'
        ) g
        GROUP BY g."sessionId"
    `);
    return new Map(rows.map((row) => [row.sessionId, row]));
}

/** A session list cursor: the last row's last-seen time and id, opaque and URL-safe. */
export function encodeSessionCursor(lastSeenAt: Date, id: string): string {
    return Buffer.from(JSON.stringify([lastSeenAt.toISOString(), id]), "utf8").toString("base64url");
}

/** Null for anything this module did not write - which reads as the first page. */
export function decodeSessionCursor(raw: string | null | undefined): { at: Date; id: string } | null {
    if (!raw || raw.length > 512) return null;
    try {
        const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
        if (!Array.isArray(value) || value.length !== 2) return null;
        const [at, id] = value as unknown[];
        if (typeof at !== "string" || typeof id !== "string" || id.length === 0 || id.length > 128) return null;
        const date = new Date(at);
        return Number.isNaN(date.getTime()) ? null : { at: date, id };
    } catch {
        return null;
    }
}

export interface SessionListRow {
    readonly id: string;
    readonly ip: string | null;
    readonly browser: string;
    readonly os: string;
    readonly device: string;
    readonly country: string | null;
    readonly language: string | null;
    readonly screen: string | null;
    readonly distinctId: string | null;
    /** The visitor this visit is filed under, when there is one to merge. */
    readonly visitorId: string | null;
    readonly visits: number;
    readonly views: number;
    readonly events: number;
    readonly lastPath: string | null;
    readonly startedAt: string;
    readonly lastSeenAt: string;
}

/**
 * The sessions seen in a window, most recent first, a page at a time. Keyset
 * paged on (last seen, id) so two sessions last seen in the same millisecond
 * are neither repeated nor skipped at a page boundary.
 */
export async function sessionPage(
    window: ReportWindow,
    cursor: string | null | undefined
): Promise<{ rows: SessionListRow[]; next: string | null }> {
    const after = decodeSessionCursor(cursor);
    const sessions = await prisma.$queryRaw<
        {
            id: string;
            ip: string | null;
            browser: string;
            os: string;
            device: string;
            country: string | null;
            language: string | null;
            screen: string | null;
            distinctId: string | null;
            visitorId: string | null;
            views: number;
            startedAt: Date;
            lastSeenAt: Date;
        }[]
    >(Prisma.sql`
        SELECT s.id, s.ip, s.browser, s.os, s.device, s.country, s.language, s.screen,
               s."distinctId", s."visitorId", s.views, s."startedAt", s."lastSeenAt"
        FROM "AnalyticsSession" s
        WHERE s."siteId" = ${window.siteId}::uuid
          AND s."lastSeenAt" >= ${new Date(window.from)} AND s."startedAt" < ${new Date(window.to)}${sessionSql(window.filters)}
          ${after ? Prisma.sql`AND (s."lastSeenAt", s.id) < (${after.at}, ${after.id})` : Prisma.empty}
        ORDER BY s."lastSeenAt" DESC, s.id DESC
        LIMIT ${SESSION_PAGE + 1}
    `);
    const page = sessions.slice(0, SESSION_PAGE);
    const counts = await sessionCounts(page.map((session) => session.id));
    const last = page[page.length - 1];
    return {
        rows: page.map((session) => {
            const count = counts.get(session.id);
            return {
                id: session.id,
                ip: session.ip,
                browser: session.browser,
                os: session.os,
                device: session.device,
                country: session.country,
                language: session.language,
                screen: session.screen,
                distinctId: session.distinctId,
                visitorId: session.visitorId,
                visits: count?.visits ?? 1,
                views: count?.views ?? session.views,
                events: count?.events ?? 0,
                lastPath: count?.lastPath ?? null,
                startedAt: session.startedAt.toISOString(),
                lastSeenAt: session.lastSeenAt.toISOString()
            };
        }),
        next: sessions.length > SESSION_PAGE && last ? encodeSessionCursor(last.lastSeenAt, last.id) : null
    };
}

export interface SessionStats {
    readonly visitors: number;
    /** Null where the window is drawn from daily totals, which keep no visits. */
    readonly visits: number | null;
    readonly views: number;
    readonly countries: number;
    readonly source: "raw" | "daily";
}

/** The numbers above the session list: visitors, visits, views and countries. */
export async function sessionStats(window: ReportWindow): Promise<SessionStats> {
    if (window.to - window.from > RAW_MAX_MS) {
        const day = { gte: new Date(core.visitDay(window.from)), lt: new Date(window.to) };
        const [totals, countries] = await Promise.all([
            prisma.analyticsDay.aggregate({
                where: { siteId: window.siteId, dimension: "total", day },
                _sum: { visitors: true, views: true }
            }),
            prisma.analyticsDay.findMany({
                where: { siteId: window.siteId, dimension: "country", day, visitors: { gt: 0 } },
                distinct: ["value"],
                select: { value: true },
                take: 400
            })
        ]);
        return {
            visitors: totals._sum.visitors ?? 0,
            visits: null,
            views: totals._sum.views ?? 0,
            countries: countries.filter((row) => row.value !== "").length,
            source: "daily"
        };
    }
    const [sessions, events] = await Promise.all([
        prisma.$queryRaw<{ visitors: number; countries: number }[]>(Prisma.sql`
            SELECT count(*)::int AS visitors, count(DISTINCT s.country)::int AS countries
            FROM "AnalyticsSession" s
            WHERE s."siteId" = ${window.siteId}::uuid
              AND s."lastSeenAt" >= ${new Date(window.from)} AND s."startedAt" < ${new Date(window.to)}${sessionSql(window.filters)}
        `),
        prisma.$queryRaw<{ visits: number; views: number }[]>(Prisma.sql`
            WITH ${eventsCte(window)}
            SELECT count(*) FILTER (WHERE g.gap IS NULL OR g.gap > ${visitGapSql()})::int AS visits,
                   count(*) FILTER (WHERE g.kind = 'pageview')::int AS views
            FROM (SELECT ev.kind, ev.at - lag(ev.at) OVER (PARTITION BY ev."sessionId" ORDER BY ev.at) AS gap FROM ev) g
        `)
    ]);
    return {
        visitors: sessions[0]?.visitors ?? 0,
        visits: events[0]?.visits ?? 0,
        views: events[0]?.views ?? 0,
        countries: sessions[0]?.countries ?? 0,
        source: "raw"
    };
}

export interface SessionPropertyRow {
    readonly key: string;
    readonly value: string;
    readonly sessions: number;
}

/**
 * What `polaris.identify()` said about the window's sessions: every key with
 * how many sessions carry it, or one key's values when `key` is given.
 */
export async function sessionProperties(window: ReportWindow, key?: string): Promise<SessionPropertyRow[]> {
    const where = Prisma.sql`
        s."siteId" = ${window.siteId}::uuid AND s.data IS NOT NULL
        AND s."lastSeenAt" >= ${new Date(window.from)} AND s."startedAt" < ${new Date(window.to)}${sessionSql(window.filters)}`;
    if (key === undefined) {
        return prisma.$queryRaw<SessionPropertyRow[]>(Prisma.sql`
            SELECT kv.key AS key, '' AS value, count(*)::int AS sessions
            FROM "AnalyticsSession" s, jsonb_each_text(s.data::jsonb) AS kv
            WHERE ${where}
            GROUP BY kv.key ORDER BY sessions DESC, key ASC LIMIT ${LIST_CAP}
        `);
    }
    return prisma.$queryRaw<SessionPropertyRow[]>(Prisma.sql`
        SELECT kv.key AS key, coalesce(kv.value, '') AS value, count(*)::int AS sessions
        FROM "AnalyticsSession" s, jsonb_each_text(s.data::jsonb) AS kv
        WHERE ${where} AND kv.key = ${key}
        GROUP BY kv.key, kv.value ORDER BY sessions DESC, value ASC LIMIT ${LIST_CAP}
    `);
}

// --- saved reports ---------------------------------------------------------------

export interface SavedReport {
    readonly id: string;
    readonly kind: core.AnalyticsReportKind;
    readonly name: string;
    readonly definition: unknown;
    readonly updatedAt: string;
}

/** A site's saved reports, each re-validated on the way out: a row a later
 *  schema no longer accepts is skipped rather than handed to a screen. */
export async function listReports(siteId: string): Promise<SavedReport[]> {
    const rows = await prisma.analyticsReport.findMany({
        where: { siteId },
        orderBy: [{ kind: "asc" }, { name: "asc" }],
        take: 200,
        select: { id: true, kind: true, name: true, definition: true, updatedAt: true }
    });
    const out: SavedReport[] = [];
    for (const row of rows) {
        let definition: unknown;
        try {
            definition = JSON.parse(row.definition);
        } catch {
            continue;
        }
        const parsed = core.analyticsReportSchema.safeParse({ kind: row.kind, name: row.name, definition });
        if (!parsed.success) continue;
        out.push({
            id: row.id,
            kind: parsed.data.kind,
            name: parsed.data.name,
            definition: parsed.data.definition,
            updatedAt: row.updatedAt.toISOString()
        });
    }
    return out;
}

export async function saveReport(
    siteId: string,
    userId: string,
    report: core.AnalyticsReportInput,
    id?: string
): Promise<string | null> {
    const data = { kind: report.kind, name: report.name, definition: JSON.stringify(report.definition) };
    if (id) {
        const updated = await prisma.analyticsReport.updateMany({ where: { id, siteId }, data });
        return updated.count ? id : null;
    }
    const count = await prisma.analyticsReport.count({ where: { siteId } });
    if (count >= 200) return null;
    const row = await prisma.analyticsReport.create({
        data: { ...data, siteId, createdById: userId },
        select: { id: true }
    });
    return row.id;
}

export async function deleteReport(siteId: string, id: string): Promise<boolean> {
    const removed = await prisma.analyticsReport.deleteMany({ where: { id, siteId } });
    return removed.count > 0;
}

// --- a site's history ------------------------------------------------------------

/** Wipe what a site recorded: visits, events and the daily totals. The site, its
 *  key, its settings and its saved reports stay. */
export async function resetSiteData(siteId: string): Promise<void> {
    await prisma.$transaction([
        prisma.analyticsEvent.deleteMany({ where: { siteId } }),
        prisma.analyticsSession.deleteMany({ where: { siteId } }),
        prisma.analyticsDay.deleteMany({ where: { siteId } })
    ]);
}
