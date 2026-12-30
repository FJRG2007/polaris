/**
 * The decisions around the Starlink dish, apart from reaching it: how often to
 * look for one that may not exist, when something is worth saying, and which
 * dish event a public-address change belongs to. Pure, so each can be asserted.
 */

import type { DishStatus } from "./decode";

const MINUTE = 60_000;

/** A dish that answers is asked again this soon. */
export const POLL_MS = 90_000;
/** The first retry after a miss; each following miss doubles it. */
const RETRY_MS = 2 * MINUTE;
/** A dish that was there is looked for again at least this often. */
const RETRY_SEEN_CAP_MS = 10 * MINUTE;
/** Somewhere that never had one is checked a few times a day: a dish may be plugged in later. */
const RETRY_NEVER_CAP_MS = 6 * 60 * MINUTE;
/** Consecutive misses, on a dish that had answered, before it is called offline. */
export const OFFLINE_AFTER_MISSES = 3;
/** Obstruction at or above this share of the sky... */
export const OBSTRUCTION_ALERT = 0.05;
/** ...held for this many looks in a row (about 7 minutes), and cleared below this. */
export const OBSTRUCTION_POLLS = 5;
export const OBSTRUCTION_CLEAR = 0.03;
/** An outage this long is worth a notice. */
export const OUTAGE_ALERT_MS = 60_000;
/** Only an outage this recent is announced: enabling the app does not replay the dish's backlog. */
export const OUTAGE_NEWS_MS = 30 * MINUTE;

export interface Snapshot {
    readonly at: number;
    readonly status: DishStatus;
    /** From the dish's per-second history: means over the ring it holds. */
    readonly pingDropRate: number | null;
    readonly pingLatencyMs: number | null;
}

export interface StarlinkState {
    readonly everSeen: boolean;
    readonly firstSeenAt: number | null;
    readonly lastSeenAt: number | null;
    readonly misses: number;
    /** Not asked again before this. */
    readonly nextAt: number;
    readonly offlineAlerted: boolean;
    readonly obstructedPolls: number;
    readonly obstructionAlerted: boolean;
    /** Outage keys already announced, newest last. */
    readonly announced: readonly string[];
    /** Whether a private network of this server covered the dish's address last look. */
    readonly shadowed: boolean;
    readonly snapshot: Snapshot | null;
}

export const EMPTY_STATE: StarlinkState = {
    everSeen: false,
    firstSeenAt: null,
    lastSeenAt: null,
    misses: 0,
    nextAt: 0,
    offlineAlerted: false,
    obstructedPolls: 0,
    obstructionAlerted: false,
    announced: [],
    shadowed: false,
    snapshot: null
};

export function parseState(raw: string | null): StarlinkState {
    if (!raw) return EMPTY_STATE;
    try {
        const parsed = JSON.parse(raw) as Partial<StarlinkState>;
        return {
            ...EMPTY_STATE,
            ...parsed,
            // Kept by a version that could not go around a covering network:
            // look now rather than after its backed-off wait.
            ...(parsed.shadowed === undefined ? { nextAt: 0 } : {}),
            announced: Array.isArray(parsed.announced) ? parsed.announced : []
        };
    } catch {
        return EMPTY_STATE;
    }
}

export const isDue = (state: StarlinkState, now: number): boolean => now >= state.nextAt;

/** How long to leave it before asking again after `misses` unanswered looks in a row. */
export function retryDelay(misses: number, everSeen: boolean): number {
    const cap = everSeen ? RETRY_SEEN_CAP_MS : RETRY_NEVER_CAP_MS;
    return Math.min(cap, RETRY_MS * 2 ** (Math.max(1, Math.min(misses, 16)) - 1));
}

export function afterMiss(state: StarlinkState, now: number): StarlinkState {
    const misses = state.misses + 1;
    return { ...state, misses, nextAt: now + retryDelay(misses, state.everSeen) };
}

export function afterAnswer(state: StarlinkState, snapshot: Snapshot, now: number): StarlinkState {
    return {
        ...state,
        everSeen: true,
        firstSeenAt: state.firstSeenAt ?? now,
        lastSeenAt: now,
        misses: 0,
        nextAt: now + POLL_MS,
        snapshot
    };
}

export type StarlinkNotice =
    | { readonly event: "offline" }
    | { readonly event: "obstruction"; readonly percent: number }
    | {
          readonly event: "outage";
          readonly cause: string;
          readonly seconds: number;
          readonly key: string;
      };

export interface OutageNews {
    readonly key: string;
    readonly cause: string;
    readonly startedAt: number;
    readonly durationMs: number;
}

export interface Look {
    readonly answered: boolean;
    readonly status?: DishStatus;
    readonly outages?: readonly OutageNews[];
}

/** What is worth saying after this look, and the state that remembers it was said. */
export function decideNotices(
    state: StarlinkState,
    look: Look,
    now: number
): { state: StarlinkState; notices: StarlinkNotice[] } {
    const notices: StarlinkNotice[] = [];
    let next = state;
    if (!look.answered) {
        if (state.everSeen && state.misses >= OFFLINE_AFTER_MISSES && !state.offlineAlerted) {
            notices.push({ event: "offline" });
            next = { ...next, offlineAlerted: true };
        }
        return { state: next, notices };
    }
    next = { ...next, offlineAlerted: false };

    const fraction = look.status?.obstructedFraction ?? null;
    if (fraction !== null && fraction >= OBSTRUCTION_ALERT) {
        const polls = next.obstructedPolls + 1;
        next = { ...next, obstructedPolls: polls };
        if (polls >= OBSTRUCTION_POLLS && !next.obstructionAlerted) {
            notices.push({ event: "obstruction", percent: Math.round(fraction * 100) });
            next = { ...next, obstructionAlerted: true };
        }
    } else if (fraction === null || fraction < OBSTRUCTION_CLEAR) {
        next = { ...next, obstructedPolls: 0, obstructionAlerted: false };
    }

    const fresh = (look.outages ?? []).filter(
        (outage) =>
            outage.durationMs >= OUTAGE_ALERT_MS &&
            now - outage.startedAt <= OUTAGE_NEWS_MS &&
            !next.announced.includes(outage.key)
    );
    for (const outage of fresh) {
        notices.push({
            event: "outage",
            cause: outage.cause,
            seconds: Math.round(outage.durationMs / 1000),
            key: outage.key
        });
    }
    if (fresh.length > 0) {
        next = {
            ...next,
            announced: [...next.announced, ...fresh.map((one) => one.key)].slice(-40)
        };
    }
    return { state: next, notices };
}

export interface DishEvent {
    readonly kind: "outage" | "reboot";
    readonly cause: string | null;
    readonly startedAt: number;
    readonly durationMs: number;
}

/** What the dish did around an address change: said as one of these. */
export type IpChangeLabel =
    | { readonly kind: "outage"; readonly cause: string; readonly seconds: number }
    | { readonly kind: "reboot" }
    | { readonly kind: "none" };

/** The address is noticed after the line is back, up to this long after an event ends... */
const AFTER_MS = 10 * MINUTE;
/** ...and the sampler's minute can run just before the dish records an outage's start. */
const BEFORE_MS = 2 * MINUTE;

/**
 * The dish event an address change belongs to: one whose span, widened by the
 * margins, holds the change; the closest when several do. `null` when the dish
 * was not being watched yet, so nothing can be said either way - never "none".
 */
export function labelIpChange(
    at: number,
    events: readonly DishEvent[],
    watchedSince: number | null
): IpChangeLabel | null {
    if (watchedSince === null || at < watchedSince) return null;
    let best: { event: DishEvent; gap: number } | null = null;
    for (const event of events) {
        const end = event.startedAt + event.durationMs;
        if (at < event.startedAt - BEFORE_MS || at > end + AFTER_MS) continue;
        const gap = at < event.startedAt ? event.startedAt - at : Math.max(0, at - end);
        if (
            !best ||
            gap < best.gap ||
            (gap === best.gap && event.durationMs > best.event.durationMs)
        ) {
            best = { event, gap };
        }
    }
    if (!best) return { kind: "none" };
    return best.event.kind === "reboot"
        ? { kind: "reboot" }
        : {
              kind: "outage",
              cause: best.event.cause ?? "unknown",
              seconds: Math.round(best.event.durationMs / 1000)
          };
}

/** What the dish recorded during one outage of the line that runs through it. */
export type DishOutageLabel =
    | { readonly kind: "outage"; readonly cause: string; readonly seconds: number }
    | { readonly kind: "reboot" };

/** The router and the dish notice the same drop at slightly different moments. */
const DRIFT_MS = 2 * MINUTE;

/**
 * The dish event behind a line outage: the one that shares most of it, the
 * margins included. Null when none matches.
 */
export function labelLineOutage(
    from: number,
    to: number | null,
    events: readonly DishEvent[],
    now: number
): DishOutageLabel | null {
    let best: { event: DishEvent; shared: number } | null = null;
    for (const event of events) {
        const shared =
            Math.min((to ?? now) + DRIFT_MS, event.startedAt + event.durationMs) -
            Math.max(from - DRIFT_MS, event.startedAt);
        if (shared < 0) continue;
        if (!best || shared > best.shared) best = { event, shared };
    }
    if (!best) return null;
    return best.event.kind === "reboot"
        ? { kind: "reboot" }
        : {
              kind: "outage",
              cause: best.event.cause ?? "unknown",
              seconds: Math.round(best.event.durationMs / 1000)
          };
}

/**
 * The MAC prefixes of Space Exploration Technologies in the IEEE MA-L registry
 * (https://standards-oui.ieee.org/oui/oui.txt, read 2026-12-30: 00-26-12 is its
 * only entry). Add one only from that registry, never from a sighting.
 */
const STARLINK_OUIS: readonly string[] = ["00:26:12"];

export const isStarlinkMac = (mac: string | undefined): boolean =>
    STARLINK_OUIS.includes((mac ?? "").toUpperCase().replace(/-/g, ":").slice(0, 8));

/**
 * The ports whose gateway is a Starlink router, from the router's ARP table. A
 * gateway the table does not hold right now keeps what was found before.
 */
export function starlinkGateways(
    gateways: ReadonlyMap<string, string>,
    arp: readonly Readonly<Record<string, string | undefined>>[],
    before: readonly string[]
): string[] {
    return [...gateways]
        .filter(([port, gateway]) => {
            const mac = arp.find((one) => one.interface === port && one.address === gateway)?.[
                "mac-address"
            ];
            return mac ? isStarlinkMac(mac) : before.includes(port);
        })
        .map(([port]) => port)
        .sort();
}

/**
 * Which of a router's lines run through the dish: those whose gateway is a
 * Starlink router or that are named Starlink, else those holding a carrier-grade NAT address (100.64.0.0/10), as Starlink hands out.
 */
export function starlinkPorts(
    lines: readonly {
        readonly port: string;
        readonly name: string;
        readonly address: string | null;
    }[],
    /** Ports whose gateway carries a Starlink router's MAC. */
    detected: ReadonlySet<string> = new Set()
): ReadonlySet<string> {
    const named = lines.filter((line) => detected.has(line.port) || /starlink/i.test(line.name));
    const chosen = named.length
        ? named
        : lines.filter((line) =>
              /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(line.address ?? "")
          );
    return new Set(chosen.map((line) => line.port));
}
