/**
 * The Starlink dish, watched from here. Nothing is configured: a dish is found
 * by asking its fixed local address, and a place without one is asked about less
 * and less often, with one debug line on the first miss rather than a log full of
 * them. What the dish reports is kept - its latest answer, and the outages and
 * reboots it records - so the Router screen reads from Polaris's own store
 * instead of waiting on the dish, and a public-address change can be set beside
 * whatever the dish did at that moment.
 *
 * Server-only.
 */

import { detectedStarlinkPorts } from "./detect";
import * as rules from "./rules";
import { prisma } from "@polaris/db";
import { emptyRequest } from "./protobuf";
import { getCapabilities } from "@polaris/config";
import { HostdClient } from "@polaris/hostd-client";
import { answer, callDish, DISH_HOST } from "./transport";
import { listEquipment } from "@/lib/router/equipment/service";
import { readWanPlan } from "@/lib/router/equipment/network-service";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { getSetting, setSetting } from "@/lib/setting-store";
import { notifyOperators } from "@/lib/notifications/operators";
import { HOUR_RETENTION_MS } from "@/lib/connectivity/line-samples";
import { decodeHistory, decodeStatus, GET_HISTORY, GET_STATUS, instantOf } from "./decode";

const STATE_KEY = "router.starlink.state";
const HREF = "/router/equipment";

export const STARLINK_NOTICES = {
    offline: "network.starlinkOffline",
    obstruction: "network.starlinkObstruction",
    outage: "network.starlinkOutage"
} as const;

type Words = (t: NamespaceTranslator<"notices">) => { title: string; body: string };

function wordsOf(notice: rules.StarlinkNotice): Words {
    switch (notice.event) {
        case "offline":
            return (t) => ({ title: t("starlink.offlineTitle"), body: t("starlink.offlineBody") });
        case "obstruction":
            return (t) => ({
                title: t("starlink.obstructionTitle"),
                body: t("starlink.obstructionBody", { percent: notice.percent })
            });
        case "outage":
            return (t) => ({
                title: t("starlink.outageTitle"),
                body: t("starlink.outageBody", {
                    cause: t(`starlink.causes.${notice.cause}` as Parameters<typeof t>[0]),
                    seconds: notice.seconds
                })
            });
    }
}

async function announce(notice: rules.StarlinkNotice): Promise<void> {
    const say = wordsOf(notice);
    await notifyOperators({
        permission: "system.manage",
        event: STARLINK_NOTICES[notice.event],
        title: notice.event,
        body: notice.event,
        href: HREF,
        level: "warning",
        say
    });
}

async function readState(): Promise<rules.StarlinkState> {
    return rules.parseState(await getSetting(STATE_KEY));
}

/** The dish's outages, kept: the same outage listed again updates its row. */
async function recordOutages(
    outages: ReturnType<typeof decodeHistory>["outages"],
    uptimeS: number | null,
    now: number
): Promise<rules.OutageNews[]> {
    const news: rules.OutageNews[] = [];
    for (const outage of outages) {
        const startedAt = instantOf(outage.startNs, uptimeS, now);
        if (startedAt === null) continue;
        const dishKey = `outage:${outage.startNs}`;
        const durationMs = Math.min(outage.durationMs, 2 ** 31 - 1);
        await prisma.starlinkEvent.upsert({
            where: { dishKey },
            create: {
                kind: "outage",
                cause: outage.cause,
                startedAt: new Date(startedAt),
                durationMs,
                didSwitch: outage.didSwitch,
                dishKey
            },
            update: { durationMs, cause: outage.cause }
        });
        news.push({ key: dishKey, cause: outage.cause, startedAt, durationMs });
    }
    return news;
}

/** A dish whose uptime went backwards started over: that is a reboot, at the moment it booted. */
async function recordReboot(
    before: rules.Snapshot | null,
    uptimeS: number | null,
    now: number
): Promise<void> {
    const was = before?.status.uptimeS ?? null;
    if (was === null || uptimeS === null || uptimeS >= was) return;
    const bootedAt = now - uptimeS * 1000;
    const dishKey = `boot:${Math.round(bootedAt / 60_000)}`;
    await prisma.starlinkEvent.upsert({
        where: { dishKey },
        create: { kind: "reboot", startedAt: new Date(bootedAt), dishKey },
        update: {}
    });
}

async function save(state: rules.StarlinkState): Promise<void> {
    await setSetting(STATE_KEY, JSON.stringify(state));
}

/**
 * One read of the dish: directly, else through the host daemon, which is not on
 * the private networks that can cover the dish's address for this process.
 */
async function askDish(
    field: number,
    name: "status" | "history",
    seen: { shadowed: boolean }
): Promise<Uint8Array> {
    try {
        return await callDish(emptyRequest(field));
    } catch (error) {
        if (!getCapabilities().privateNetworks) throw error;
        const relayed = await new HostdClient().starlinkDish(name).catch(() => null);
        if (relayed) seen.shadowed = relayed.shadowed;
        if (!relayed?.reply) throw error;
        return answer(relayed.reply, relayed.grpcStatus);
    }
}

/**
 * One pass of the dish watcher, called by the scheduler under a lease. Answers
 * what it did, for the log and the tests.
 */
export async function pollStarlink(
    now = Date.now()
): Promise<"waiting" | "absent" | "offline" | "answered"> {
    const state = await readState();
    if (!rules.isDue(state, now)) return "waiting";

    let status: ReturnType<typeof decodeStatus>;
    let history: ReturnType<typeof decodeHistory> | null = null;
    const seen = { shadowed: false };
    try {
        status = decodeStatus(await askDish(GET_STATUS, "status", seen));
        history = await askDish(GET_HISTORY, "history", seen)
            .then(decodeHistory)
            .catch(() => null);
    } catch (error) {
        if (state.misses === 0) {
            console.debug(
                `polaris: no Starlink dish answered at ${DISH_HOST} (${
                    error instanceof Error ? error.message : "unknown"
                }); looking less often`
            );
        }
        const missed = { ...rules.afterMiss(state, now), shadowed: seen.shadowed };
        const decided = rules.decideNotices(missed, { answered: false }, now);
        await save(decided.state);
        for (const notice of decided.notices) await announce(notice);
        return state.everSeen ? "offline" : "absent";
    }

    const snapshot: rules.Snapshot = {
        at: now,
        status,
        pingDropRate: history?.pingDropRate ?? null,
        pingLatencyMs: history?.pingLatencyMs ?? null
    };
    await recordReboot(state.snapshot, status.uptimeS, now);
    const outages = history ? await recordOutages(history.outages, status.uptimeS, now) : [];
    const decided = rules.decideNotices(
        { ...rules.afterAnswer(state, snapshot, now), shadowed: seen.shadowed },
        { answered: true, status, outages },
        now
    );
    await save(decided.state);
    for (const notice of decided.notices) await announce(notice);
    await prisma.starlinkEvent
        .deleteMany({ where: { startedAt: { lt: new Date(now - HOUR_RETENTION_MS) } } })
        .catch((error: unknown) => console.error("polaris: pruning Starlink events failed:", error));
    return "answered";
}

export interface StarlinkEventView {
    readonly kind: "outage" | "reboot";
    readonly cause: string | null;
    readonly at: string;
    readonly durationSeconds: number;
}

export interface StarlinkView {
    /** Whether the last look found the dish; false shows the last answer as old. */
    readonly reachable: boolean;
    /** A private network of this server covers the dish's address. */
    readonly shadowed: boolean;
    readonly lastSeenAt: string | null;
    readonly snapshot: {
        readonly status: rules.Snapshot["status"];
        readonly pingDropRate: number | null;
        readonly pingLatencyMs: number | null;
    } | null;
    /** Newest first. */
    readonly events: readonly StarlinkEventView[];
}

const EVENTS_SHOWN = 50;

/** Whether any router has a Starlink behind a line, or a line named so. */
async function hasStarlinkLine(): Promise<boolean> {
    const routers = (await listEquipment()).filter((one) => one.kind === "routeros");
    const found = await Promise.all(
        routers.map(async (one) => {
            if ((await detectedStarlinkPorts(one.id)).size > 0) return true;
            const plan = await readWanPlan(one.id).catch(() => null);
            return plan?.lines.some((line) => /starlink/i.test(line.name)) ?? false;
        })
    );
    return found.includes(true);
}

const dishEvent = (row: {
    kind: string;
    cause: string | null;
    startedAt: Date;
    durationMs: number;
}): rules.DishEvent => ({
    kind: row.kind === "reboot" ? "reboot" : "outage",
    cause: row.cause,
    startedAt: row.startedAt.getTime(),
    durationMs: row.durationMs
});

/** What the screen shows, or null when there is no dish to speak of. */
export async function starlinkView(): Promise<StarlinkView | null> {
    const state = await readState();
    // Never answered: only worth saying where a network is in its way and a
    // line says there is a dish to reach.
    if (!state.everSeen && !(state.shadowed && (await hasStarlinkLine()))) return null;
    const events = await prisma.starlinkEvent.findMany({
        orderBy: { startedAt: "desc" },
        take: EVENTS_SHOWN,
        select: { kind: true, cause: true, startedAt: true, durationMs: true }
    });
    return {
        reachable: state.everSeen && state.misses === 0,
        shadowed: state.shadowed,
        lastSeenAt: state.lastSeenAt === null ? null : new Date(state.lastSeenAt).toISOString(),
        snapshot: state.snapshot && {
            status: state.snapshot.status,
            pingDropRate: state.snapshot.pingDropRate,
            pingLatencyMs: state.snapshot.pingLatencyMs
        },
        events: events.map((event) => ({
            kind: event.kind === "reboot" ? "reboot" : "outage",
            cause: event.cause,
            at: event.startedAt.toISOString(),
            durationSeconds: Math.round(event.durationMs / 1000)
        }))
    };
}

/** An outage's row starts before the change it explains: look this far back for it. */
const SPAN_GUARD_MS = 24 * 3_600_000;

/**
 * Which dish event each address change belongs to, in the order given. All null
 * when no dish has ever answered here - the address history then reads as it
 * always did.
 */
export async function labelIpChanges(
    changes: readonly { readonly at: Date }[]
): Promise<(rules.IpChangeLabel | null)[]> {
    const state = await readState();
    if (state.firstSeenAt === null || changes.length === 0) return changes.map(() => null);
    const oldest = Math.min(...changes.map((change) => change.at.getTime()));
    const rows = await prisma.starlinkEvent.findMany({
        where: { startedAt: { gte: new Date(oldest - SPAN_GUARD_MS) } },
        orderBy: { startedAt: "asc" },
        take: 5000,
        select: { kind: true, cause: true, startedAt: true, durationMs: true }
    });
    const events = rows.map(dishEvent);
    return changes.map((change) =>
        rules.labelIpChange(change.at.getTime(), events, state.firstSeenAt)
    );
}

/**
 * The dish event behind each span, in the order given; all null when no dish has
 * ever answered here.
 */
export async function labelDishOutages(
    spans: readonly { readonly from: number; readonly to: number | null }[],
    now = Date.now()
): Promise<(rules.DishOutageLabel | null)[]> {
    if (spans.length === 0) return [];
    const state = await readState();
    if (!state.everSeen) return spans.map(() => null);
    const oldest = spans.reduce((first, span) => Math.min(first, span.from), now);
    const rows = await prisma.starlinkEvent.findMany({
        where: { startedAt: { gte: new Date(oldest - SPAN_GUARD_MS) } },
        orderBy: { startedAt: "desc" },
        take: 5000,
        select: { kind: true, cause: true, startedAt: true, durationMs: true }
    });
    const events = rows.map(dishEvent);
    return spans.map((span) => rules.labelLineOutage(span.from, span.to, events, now));
}
