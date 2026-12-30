/**
 * Monitors: the list, one of them, saving, pausing, deleting and testing. Every
 * function takes the caller's access and holds each row to it, so an action has
 * nothing to check beyond its input.
 *
 * Server-only.
 */

import { probe } from "./probe";
import { readPlaces } from "./vantage";
import { expectation } from "./checkins";
import { byHostnames } from "./deployed-state";
import { checkinState, runCheckNow } from "./runner";
import { readServerOptions } from "@/lib/server-options";
import { randomBytes } from "node:crypto";
import { monitorCondition } from "./alerts";
import type { CheckInput } from "./schemas";
import { Prisma, prisma } from "@polaris/db";
import { resolveCondition } from "@/lib/notification-service";
import { SAFE_METHODS, evaluate, type CheckSpec } from "./checks";
import { dayStart, SAMPLE_RETENTION_MS, uptimePercent } from "@polaris/core";
import type { Beat, MonitorList, MonitorRow, MonitorView, ProbeAnswer } from "./views";
import { MonitorRefusal, readableWhere, writableWhere, type MonitorAccess } from "./access";

/** Beats drawn in a row's heartbeat bar. */
export const BAR_BEATS = 30;
/** A test run never waits longer than this, whatever the monitor's timeout. */
const TEST_TIMEOUT_MS = 8000;
const DAY_MS = 86_400_000;

type Stored = Prisma.StatusCheckGetPayload<Record<string, never>>;

/** Whether a monitor sends more than a read: another method, headers or a body. */
export function isAdvanced(check: {
    method?: string;
    headers?: string;
    requestBody?: string;
}): boolean {
    return (
        !SAFE_METHODS.includes(check.method ?? "GET") ||
        Boolean(check.headers) ||
        Boolean(check.requestBody)
    );
}

/** When a watched job is next expected, as of now. */
function expectedOf(row: Stored): Pick<MonitorView, "nextExpectedAt" | "overdue"> {
    if (row.kind !== "push" || !row.enabled) return { nextExpectedAt: null, overdue: null };
    const { nextAt, overdue } = expectation(checkinState(row), new Date());
    return { nextExpectedAt: nextAt?.toISOString() ?? null, overdue };
}

function view(row: Stored, canEdit: boolean): MonitorView {
    return {
        id: row.id,
        name: row.name,
        tags: row.tags,
        kind: row.kind,
        target: row.target,
        port: row.port,
        expectStatus: row.expectStatus,
        keyword: row.keyword,
        dnsType: row.dnsType,
        dnsExpect: row.dnsExpect,
        intervalSec: row.intervalSec,
        timeoutMs: row.timeoutMs,
        enabled: row.enabled,
        lastStatus: row.lastStatus,
        lastLatencyMs: row.lastLatencyMs,
        lastError: row.lastError,
        lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
        method: row.method,
        headers: canEdit ? row.headers : "",
        requestBody: canEdit ? row.requestBody : "",
        followRedirects: row.followRedirects,
        keywordAbsent: row.keywordAbsent,
        jsonPath: row.jsonPath,
        jsonExpect: row.jsonExpect,
        maxLatencyMs: row.maxLatencyMs,
        certWarnDays: row.certWarnDays,
        certExpiresAt: row.certExpiresAt?.toISOString() ?? null,
        pushToken: canEdit ? row.pushToken : null,
        graceSec: row.graceSec,
        lastBeatAt: row.lastBeatAt?.toISOString() ?? null,
        cron: row.cron,
        timeZone: row.timeZone,
        runStartedAt: row.runStartedAt?.toISOString() ?? null,
        ...expectedOf(row),
        failAfter: row.failAfter,
        maintenanceStartsAt: row.maintenanceStartsAt?.toISOString() ?? null,
        maintenanceEndsAt: row.maintenanceEndsAt?.toISOString() ?? null,
        canEdit,
        fromServers: [],
        places: [],
        deployed: null
    };
}

/** Each monitor's uptime and last beats, in three queries for the whole page. */
async function figures(rows: readonly Stored[], access: MonitorAccess): Promise<MonitorRow[]> {
    if (rows.length === 0) return [];
    const now = new Date();
    const ids = rows.map((row) => row.id);
    const daysFrom = (count: number) => new Date(dayStart(now).getTime() - (count - 1) * DAY_MS);
    const sums = (count: number) =>
        prisma.statusDay.groupBy({
            by: ["checkId"],
            where: { checkId: { in: ids }, day: { gte: daysFrom(count) } },
            _sum: { total: true, up: true }
        });
    const [recent, week, month, beats, writable] = await Promise.all([
        prisma.statusSample.groupBy({
            by: ["checkId", "ok"],
            where: {
                checkId: { in: ids },
                at: { gt: new Date(now.getTime() - SAMPLE_RETENTION_MS) }
            },
            _count: { _all: true }
        }),
        sums(7),
        sums(30),
        // One index walk per monitor, newest first, stopped at the bar's width.
        prisma.$queryRaw<{ checkId: string; at: Date; ok: boolean }[]>`
            SELECT s."checkId", s."at", s."ok"
            FROM unnest(${ids}::uuid[]) AS m(id)
            CROSS JOIN LATERAL (
                SELECT "checkId", "at", "ok" FROM "StatusSample"
                WHERE "checkId" = m.id ORDER BY "at" DESC LIMIT ${BAR_BEATS}
            ) AS s`,
        access.manager
            ? Promise.resolve(rows.map((row) => ({ id: row.id })))
            : prisma.statusCheck.findMany({
                  where: { AND: [{ id: { in: ids } }, writableWhere(access)] },
                  select: { id: true }
              })
    ]);
    const editable = new Set(writable.map((row) => row.id));
    const percent = (list: typeof week, id: string) => {
        const found = list.find((entry) => entry.checkId === id);
        return found
            ? uptimePercent([
                  { day: "", total: found._sum.total ?? 0, up: found._sum.up ?? 0 }
              ])
            : null;
    };
    const bars = new Map<string, Beat[]>();
    for (const beat of [...beats].sort((a, b) => a.at.getTime() - b.at.getTime())) {
        const bar = bars.get(beat.checkId) ?? [];
        bar.push({ at: beat.at.toISOString(), ok: beat.ok });
        bars.set(beat.checkId, bar);
    }
    return rows.map((row) => {
        let total = 0;
        let up = 0;
        for (const entry of recent) {
            if (entry.checkId !== row.id) continue;
            total += entry._count._all;
            if (entry.ok) up += entry._count._all;
        }
        return {
            ...view(row, editable.has(row.id)),
            uptime: {
                "24h": uptimePercent([{ day: "", total, up }]),
                "7d": percent(week, row.id),
                "30d": percent(month, row.id)
            },
            beats: bars.get(row.id) ?? []
        };
    });
}

export async function listMonitors(
    access: MonitorAccess,
    request: { limit: number; query: string; tag: string }
): Promise<MonitorList> {
    const scope = readableWhere(access);
    const where: Prisma.StatusCheckWhereInput = {
        AND: [
            scope,
            request.query
                ? {
                      OR: [
                          { name: { contains: request.query, mode: "insensitive" } },
                          { target: { contains: request.query, mode: "insensitive" } }
                      ]
                  }
                : {},
            request.tag ? { tags: { has: request.tag } } : {}
        ]
    };
    const [rows, down, tagged] = await Promise.all([
        prisma.statusCheck.findMany({
            where,
            orderBy: [{ name: "asc" }, { id: "asc" }],
            // One past the page: the extra row is how "more" is known.
            take: request.limit + 1
        }),
        prisma.statusCheck.count({
            where: { AND: [scope, { enabled: true, lastStatus: "down" }] }
        }),
        prisma.statusCheck.findMany({
            where: { AND: [scope, { tags: { isEmpty: false } }] },
            select: { tags: true },
            take: 2000
        })
    ]);
    return {
        // The list draws none of what may hold a key, so it is not sent at all.
        monitors: (await figures(rows.slice(0, request.limit), access)).map((monitor) => ({
            ...monitor,
            headers: "",
            requestBody: "",
            pushToken: null
        })),
        more: rows.length > request.limit,
        tags: [...new Set(tagged.flatMap((row) => row.tags))].sort(),
        down,
        canCreate: access.manager || access.pages.length > 0,
        manager: access.manager
    };
}

export async function getMonitor(access: MonitorAccess, id: string): Promise<MonitorRow> {
    const row = await prisma.statusCheck.findFirst({
        where: { AND: [{ id }, readableWhere(access)] }
    });
    if (!row) throw new MonitorRefusal("gone");
    const [monitor, facts] = await Promise.all([
        figures([row], access).then((rows) => rows[0]!),
        // What Deploy and the servers know stays with whoever runs monitors.
        access.manager ? managerFacts(row) : null
    ]);
    return facts ? { ...monitor, ...facts } : monitor;
}

async function managerFacts(
    row: Stored
): Promise<Pick<MonitorView, "fromServers" | "places" | "deployed">> {
    const hostname =
        row.kind === "http" && URL.canParse(row.target) ? new URL(row.target).hostname : null;
    const [deployed, fromServers] = await Promise.all([
        hostname ? byHostnames([hostname]) : null,
        // One that is gone is left out, so the next save forgets it.
        row.vantageIds.length > 0
            ? prisma.host.findMany({
                  where: { id: { in: row.vantageIds } },
                  select: { id: true, name: true },
                  orderBy: [{ name: "asc" }, { id: "asc" }]
              })
            : []
    ]);
    return {
        fromServers,
        places: readPlaces(row.vantageResults),
        deployed: (hostname && deployed?.[hostname]) || null
    };
}

/** The stored row for a monitor, every field the kind does not use cleared. */
export function checkRow(input: CheckInput) {
    const base = {
        kind: input.kind as string,
        name: input.name,
        tags: input.tags,
        maintenanceStartsAt: input.maintenanceStartsAt,
        maintenanceEndsAt: input.maintenanceEndsAt,
        target: "",
        intervalSec: input.intervalSec,
        timeoutMs: input.timeoutMs,
        enabled: input.enabled,
        failAfter: input.failAfter,
        port: null as number | null,
        expectStatus: null as number | null,
        keyword: "",
        keywordAbsent: false,
        jsonPath: "",
        jsonExpect: "",
        method: "GET" as string,
        headers: "",
        requestBody: "",
        followRedirects: false,
        maxLatencyMs: null as number | null,
        certWarnDays: null as number | null,
        dnsType: null as string | null,
        dnsExpect: "",
        graceSec: 60,
        cron: "",
        timeZone: "UTC",
        vantageIds: "fromServers" in input ? input.fromServers : []
    };
    switch (input.kind) {
        case "http":
            return {
                ...base,
                target: input.target as string,
                expectStatus: input.expectStatus,
                keyword: input.keyword,
                keywordAbsent: input.keywordAbsent,
                jsonPath: input.jsonPath,
                jsonExpect: input.jsonExpect,
                method: input.method,
                headers: input.headers,
                requestBody: ["GET", "HEAD"].includes(input.method) ? "" : input.requestBody,
                followRedirects: input.followRedirects,
                maxLatencyMs: input.maxLatencyMs,
                certWarnDays: input.certWarnDays
            };
        case "tcp":
        case "ping":
            return {
                ...base,
                target: input.target,
                port: input.port,
                maxLatencyMs: input.maxLatencyMs
            };
        case "icmp":
            return { ...base, target: input.target, maxLatencyMs: input.maxLatencyMs };
        case "tls":
            return {
                ...base,
                target: input.target,
                port: input.port,
                certWarnDays: input.certWarnDays
            };
        case "dns":
            return {
                ...base,
                target: input.target,
                dnsType: input.dnsType,
                dnsExpect: input.dnsExpect
            };
        case "push":
            return {
                ...base,
                graceSec: input.graceSec,
                cron: input.cron,
                timeZone: input.cron ? input.timeZone : "UTC"
            };
    }
}

/** A service of a page the caller may edit; refused otherwise. */
async function editableService(access: MonitorAccess, componentId: string): Promise<void> {
    const service = await prisma.statusComponent.findUnique({
        where: { id: componentId },
        select: { pageId: true }
    });
    if (!service || (!access.manager && !access.pages.includes(service.pageId))) {
        throw new MonitorRefusal("notAllowed");
    }
}

/**
 * The servers a monitor is saved with. Whoever runs monitors chooses among their
 * own servers and the ones it already had; anybody else keeps what it had.
 */
async function serversFor(
    access: MonitorAccess,
    asked: readonly string[],
    stored: readonly string[]
): Promise<string[]> {
    if (!access.manager) return [...stored];
    const chosen = [...new Set(asked)];
    const added = chosen.filter((one) => !stored.includes(one));
    if (added.length === 0) return chosen;
    const { items } = await readServerOptions(access.userId, {
        query: "",
        cursor: null,
        limit: added.length,
        ids: added,
        filter: {}
    });
    if (items.length !== added.length) throw new MonitorRefusal("serverGone");
    return chosen;
}

/** The person's servers a monitor can also be checked from, a page at a time. */
export async function monitorServers(
    access: MonitorAccess,
    request: { query: string; cursor: string | null }
): Promise<{ items: { id: string; name: string }[]; next: string | null }> {
    if (!access.manager) throw new MonitorRefusal("notAllowed");
    const page = await readServerOptions(access.userId, {
        ...request,
        limit: 50,
        filter: { active: true }
    });
    return { items: page.items.map(({ id, name }) => ({ id, name })), next: page.next };
}

/**
 * Creates or changes a monitor. The caller runs it (`runCheckNow`) after
 * answering, so its first result arrives without anybody waiting on it.
 */
export async function saveMonitor(
    access: MonitorAccess,
    id: string | null,
    input: CheckInput
): Promise<{ id: string }> {
    const row = checkRow(input);
    // Writing to an address - another method, headers or a body - from inside the
    // network stays with whoever runs monitors.
    if (!access.manager && isAdvanced(row)) throw new MonitorRefusal("advanced");
    const stored = id
        ? await prisma.statusCheck.findFirst({ where: { AND: [{ id }, writableWhere(access)] } })
        : null;
    if (id && !stored) throw new MonitorRefusal("notAllowed");
    if (stored && !access.manager && isAdvanced(stored)) throw new MonitorRefusal("advanced");
    if (input.componentId) await editableService(access, input.componentId);
    else if (!stored && !access.manager) throw new MonitorRefusal("notAllowed");

    const now = new Date();
    const pushToken =
        input.kind === "push" ? (stored?.pushToken ?? randomBytes(32).toString("base64url")) : null;
    const vantageIds = await serversFor(access, row.vantageIds, stored?.vantageIds ?? []);
    const data = {
        ...row,
        vantageIds,
        pushToken,
        nextRunAt: now,
        failStreak: 0,
        failingSince: null
    };
    if (!stored) {
        return prisma.statusCheck.create({
            data: {
                ...data,
                createdById: access.userId,
                ...(input.componentId
                    ? { links: { create: { componentId: input.componentId } } }
                    : {})
            },
            select: { id: true }
        });
    }
    // Another thing watched: what was known about the old one does not apply.
    const changed = stored.kind !== row.kind || stored.target !== row.target;
    const over = changed || !row.enabled;
    // A new schedule is counted from now, not against the old one's reports.
    const rearmed =
        changed ||
        stored.cron !== row.cron ||
        stored.timeZone !== row.timeZone ||
        (row.enabled && !stored.enabled);
    await prisma.statusCheck.update({
        where: { id: stored.id },
        data: {
            ...data,
            ...(rearmed ? { armedAt: now, runStartedAt: null, missedFor: null } : {}),
            ...(changed
                ? { certExpiresAt: null, certWarnedFor: null, lastStatus: null, lastError: null }
                : {}),
            // A paused monitor is nobody's outage.
            ...(over ? { alertedDownAt: null } : {})
        }
    });
    if (over) await endOutage(stored.id, now);
    return { id: stored.id };
}

async function endOutage(checkId: string, at: Date): Promise<void> {
    await prisma.monitorOutage.updateMany({
        where: { checkId, endedAt: null },
        data: { endedAt: at }
    });
    await resolveCondition(monitorCondition(checkId));
}

export async function setMonitorEnabled(
    access: MonitorAccess,
    id: string,
    enabled: boolean
): Promise<void> {
    const now = new Date();
    const { count } = await prisma.statusCheck.updateMany({
        where: { AND: [{ id }, writableWhere(access)] },
        data: enabled
            ? {
                  enabled,
                  nextRunAt: now,
                  armedAt: now,
                  runStartedAt: null,
                  missedFor: null,
                  failStreak: 0,
                  failingSince: null
              }
            : { enabled, alertedDownAt: null, failStreak: 0, failingSince: null }
    });
    if (count === 0) throw new MonitorRefusal("notAllowed");
    if (!enabled) await endOutage(id, now);
}

export async function deleteMonitor(access: MonitorAccess, id: string): Promise<void> {
    const { count } = await prisma.statusCheck.deleteMany({
        where: { AND: [{ id }, writableWhere(access)] }
    });
    if (count === 0) throw new MonitorRefusal("notAllowed");
    await resolveCondition(monitorCondition(id));
}

export async function checkMonitorNow(access: MonitorAccess, id: string): Promise<void> {
    const found = await prisma.statusCheck.findFirst({
        where: { AND: [{ id }, writableWhere(access)] },
        select: { id: true }
    });
    if (!found) throw new MonitorRefusal("notAllowed");
    await runCheckNow(id);
}

/**
 * One run of a monitor as typed, saved nowhere. Only a read is ever sent: a
 * test that fires on every keystroke must not POST anything.
 */
export async function testMonitor(access: MonitorAccess, input: CheckInput): Promise<ProbeAnswer> {
    if (!access.manager && access.pages.length === 0) throw new MonitorRefusal("notAllowed");
    if (input.kind === "push") throw new MonitorRefusal("invalid");
    const row = checkRow(input);
    if (!access.manager && isAdvanced(row)) throw new MonitorRefusal("advanced");
    const spec: CheckSpec = {
        ...row,
        kind: input.kind,
        dnsType: input.kind === "dns" ? input.dnsType : null,
        method: SAFE_METHODS.includes(row.method) ? row.method : "GET",
        requestBody: "",
        timeoutMs: Math.min(row.timeoutMs, TEST_TIMEOUT_MS)
    };
    const result = await probe(spec);
    const outcome = evaluate(spec, result);
    return {
        ok: outcome.ok,
        status: result.kind === "http" ? result.status : null,
        latencyMs: outcome.latencyMs,
        error: outcome.error,
        redirectedTo: result.kind === "http" ? (result.redirectedTo ?? null) : null
    };
}

/** One deployed address as the dialog's picker shows it: the id is the URL. */
export interface DeployedTarget {
    id: string;
    name: string;
}

/**
 * Polaris's own deployed addresses, a page at a time, searched by hostname or
 * app name in the database and continued on the hostname (unique).
 */
export async function deployedTargets(request: {
    query: string;
    cursor: string | null;
    limit: number;
}): Promise<{ items: DeployedTarget[]; next: string | null }> {
    const domains = await prisma.domain.findMany({
        where: {
            enabled: true,
            NOT: { kind: "release" },
            ...(request.query
                ? {
                      OR: [
                          { hostname: { contains: request.query, mode: "insensitive" as const } },
                          {
                              application: {
                                  name: { contains: request.query, mode: "insensitive" as const }
                              }
                          }
                      ]
                  }
                : {}),
            ...(request.cursor ? { hostname: { gt: request.cursor } } : {})
        },
        orderBy: { hostname: "asc" },
        // One past the page: the extra row is how the end is known without counting.
        take: request.limit + 1,
        select: { hostname: true, https: true, application: { select: { name: true } } }
    });
    const page = domains.slice(0, request.limit);
    return {
        items: page.map((domain) => ({
            id: `${domain.https ? "https" : "http"}://${domain.hostname}/`,
            name: `${domain.application.name} (${domain.hostname})`
        })),
        next: domains.length > request.limit ? (page[page.length - 1]?.hostname ?? null) : null
    };
}
