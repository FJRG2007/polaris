/**
 * When a router, a line, an access point or a device deserves a notice. Pure: a
 * state goes in with what the latest pass saw and comes out with the next state
 * and the changes worth announcing. A state has to hold for several passes before
 * it counts, a line that drops again soon after being announced stays quiet, and a
 * recovery is only announced for a drop somebody was told about.
 */

import { z } from "zod";

/** Consecutive passes a different state must hold before it counts. */
export const HOLD_PASSES = 3;
/** A line or access point that went down is announced at most this often. */
export const DOWN_COOLDOWN_MS = 10 * 60_000;
/** A device must be seen on this many passes in a row before it is called new. */
export const NEW_DEVICE_PASSES = 2;
/** Devices remembered per router: more than a home or an office has. */
export const MAX_SEEN_DEVICES = 8192;
/** Devices waiting to be confirmed as new at once. */
const MAX_PENDING_DEVICES = 512;

/** Each network's own new-device choice, per router. */
export const joinsKey = (routerId: string) => `router.alerts.joins.${routerId}`;
/** The devices a router's networks have already been seen with. */
export const devicesKey = (routerId: string) => `router.alerts.devices.${routerId}`;

const watchSchema = z.object({
    up: z.boolean(),
    /** When the current state was confirmed. */
    since: z.number(),
    /** Passes in a row that saw the other state. */
    differing: z.number().int().min(0),
    /** The drop was announced, so its recovery is. */
    told: z.boolean(),
    /** When a drop was last announced. */
    toldAt: z.number().nullable()
});
export type Watch = z.infer<typeof watchSchema>;

export const watchesSchema = z.record(z.string(), watchSchema);
export type Watches = z.infer<typeof watchesSchema>;

export type Subject = "line" | "accessPoint" | "router";

export interface Change {
    readonly key: string;
    readonly to: "up" | "down";
    /** How long it was down, for a recovery. */
    readonly downMs: number | null;
}

/** One state's next step. A first sight is a baseline: nothing is announced. */
export function step(
    before: Watch | undefined,
    up: boolean,
    now: number,
    hold = HOLD_PASSES
): { watch: Watch; change: Omit<Change, "key"> | null } {
    if (!before)
        return { watch: { up, since: now, differing: 0, told: false, toldAt: null }, change: null };
    if (before.up === up) return { watch: { ...before, differing: 0 }, change: null };
    const differing = before.differing + 1;
    if (differing < hold) return { watch: { ...before, differing }, change: null };
    if (!up) {
        const quiet = before.toldAt !== null && now - before.toldAt < DOWN_COOLDOWN_MS;
        return {
            watch: {
                up: false,
                since: now,
                differing: 0,
                told: !quiet,
                toldAt: quiet ? before.toldAt : now
            },
            change: quiet ? null : { to: "down", downMs: null }
        };
    }
    return {
        watch: { up: true, since: now, differing: 0, told: false, toldAt: before.toldAt },
        change: before.told ? { to: "up", downMs: Math.max(0, now - before.since) } : null
    };
}

/**
 * Every watched thing's next state. `seen` is what this pass observed, by key; a
 * key it did not observe is dropped (the line or access point is gone) unless
 * `keep` holds it, which is how a router that did not answer leaves its lines
 * and access points as they were.
 */
export function stepAll(
    before: Watches,
    seen: ReadonlyMap<string, boolean>,
    now: number,
    keep: (key: string) => boolean = () => false,
    hold = HOLD_PASSES
): { next: Watches; changes: Change[] } {
    const next: Watches = {};
    const changes: Change[] = [];
    for (const [key, up] of seen) {
        const result = step(before[key], up, now, hold);
        next[key] = result.watch;
        if (result.change) changes.push({ key, ...result.change });
    }
    for (const [key, watch] of Object.entries(before))
        if (!seen.has(key) && keep(key)) next[key] = watch;
    return { next, changes };
}

export const lineKey = (routerId: string, name: string) => `line:${routerId}:${name}`;
export const accessPointKey = (scope: string, mac: string) => `ap:${scope}:${mac.toUpperCase()}`;
export const routerKey = (routerId: string) => `router:${routerId}:self`;

export function keyOf(key: string): { subject: Subject; scope: string; name: string } | null {
    const [subject, scope, ...rest] = key.split(":");
    if (!scope || rest.length === 0) return null;
    const name = rest.join(":");
    if (subject === "line") return { subject: "line", scope, name };
    if (subject === "ap") return { subject: "accessPoint", scope, name };
    if (subject === "router") return { subject: "router", scope, name };
    return null;
}

/** Whether a key belongs to one of the given scopes (routers that did not answer). */
export function inScopes(key: string, scopes: ReadonlySet<string>): boolean {
    const parts = keyOf(key);
    return parts !== null && parts.subject !== "router" && scopes.has(parts.scope);
}

/* ------------------------------------------------------------ new devices */

export const deviceMemorySchema = z.object({
    /** The first pass is a baseline: every device already there is not new. */
    baselined: z.boolean(),
    /** Devices already known, newest last. */
    seen: z.array(z.string()),
    /** Devices seen on the passes since, not yet confirmed. */
    pending: z.record(z.string(), z.number().int().min(1))
});
export type DeviceMemory = z.infer<typeof deviceMemorySchema>;

export const EMPTY_MEMORY: DeviceMemory = { baselined: false, seen: [], pending: {} };

export interface Present {
    readonly mac: string;
    readonly networkId: string | null;
}

export function parseMemory(raw: string | null): DeviceMemory {
    if (!raw) return EMPTY_MEMORY;
    try {
        const parsed = deviceMemorySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : EMPTY_MEMORY;
    } catch {
        return EMPTY_MEMORY;
    }
}

/**
 * The devices that joined since the last pass, confirmed by being seen again.
 * `present` is the online devices of this pass. Devices on a network that does
 * not announce are still remembered, so turning it on later does not announce
 * everything already there.
 */
export function newDevices(
    memory: DeviceMemory,
    present: readonly Present[],
    announces: (networkId: string | null) => boolean,
    passes = NEW_DEVICE_PASSES
): { memory: DeviceMemory; joined: Present[] } {
    if (!memory.baselined)
        return {
            memory: {
                baselined: true,
                seen: present.map((one) => one.mac).slice(-MAX_SEEN_DEVICES),
                pending: {}
            },
            joined: []
        };
    const known = new Set(memory.seen);
    const pending: Record<string, number> = {};
    const joined: Present[] = [];
    const learned: string[] = [];
    for (const one of present) {
        if (known.has(one.mac)) continue;
        const count = (memory.pending[one.mac] ?? 0) + 1;
        if (count >= passes) {
            learned.push(one.mac);
            known.add(one.mac);
            if (announces(one.networkId)) joined.push(one);
        } else if (Object.keys(pending).length < MAX_PENDING_DEVICES) pending[one.mac] = count;
    }
    return {
        memory: {
            baselined: true,
            seen: [...memory.seen, ...learned].slice(-MAX_SEEN_DEVICES),
            pending
        },
        joined
    };
}

/* ------------------------------------------------------- per-network opt-in */

/** Roles whose new devices are announced until somebody chooses otherwise. */
const ANNOUNCING_ROLES = new Set(["trusted"]);

export const choicesSchema = z.record(z.string(), z.boolean());

/** A network's choice, or what its role says when nobody chose: trusted on, guest and iot off. */
export function announcesJoins(
    choices: Readonly<Record<string, boolean>>,
    network: { readonly id: string; readonly role: string }
): boolean {
    return choices[network.id] ?? ANNOUNCING_ROLES.has(network.role);
}

export function parseChoices(raw: string | null): Record<string, boolean> {
    if (!raw) return {};
    try {
        const parsed = choicesSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/* ------------------------------------------------------------------ grouping */

export type AlertEvent =
    | "network.routerLineDown"
    | "network.routerLineUp"
    | "network.routerApOffline"
    | "network.routerApOnline"
    | "network.routerNewDevice"
    | "network.routerApplyFailed"
    | "network.routerUnreachable"
    | "network.routerRebooted"
    | "network.routerApRebooted";

export interface Notice {
    readonly event: AlertEvent;
    readonly routerId: string;
    /** Line or access point names; devices are only counted. */
    readonly names: readonly string[];
    readonly count: number;
    /** The longest a recovered line or access point was down. */
    readonly downMs: number | null;
    /** The network a notice about devices is for, when it is for one. */
    readonly networkName: string | null;
}

const EVENT_OF = {
    line: { down: "network.routerLineDown", up: "network.routerLineUp" },
    accessPoint: { down: "network.routerApOffline", up: "network.routerApOnline" }
} as const;

/** Names shown in one notice; the rest are counted. */
export const MAX_NAMES = 5;

/**
 * One notice per kind, direction and router, however many things changed in the
 * pass. `nameOf` turns a key into what the reader knows it by.
 */
export function groupChanges(
    changes: readonly Change[],
    nameOf: (key: string) => string
): Notice[] {
    const groups = new Map<string, { notice: Notice; names: string[] }>();
    for (const change of changes) {
        const parts = keyOf(change.key);
        if (!parts || parts.subject === "router") continue;
        const event = EVENT_OF[parts.subject][change.to];
        const id = `${event}:${parts.scope}`;
        const found = groups.get(id);
        const name = nameOf(change.key);
        if (!found) {
            groups.set(id, {
                notice: {
                    event,
                    routerId: parts.scope,
                    names: [],
                    count: 1,
                    downMs: change.downMs,
                    networkName: null
                },
                names: [name]
            });
            continue;
        }
        found.names.push(name);
        found.notice = {
            ...found.notice,
            count: found.notice.count + 1,
            downMs:
                change.downMs === null
                    ? found.notice.downMs
                    : Math.max(found.notice.downMs ?? 0, change.downMs)
        };
    }
    return [...groups.values()].map(({ notice, names }) => ({
        ...notice,
        names: names.slice(0, MAX_NAMES)
    }));
}

/** New devices, one notice per network. */
export function groupJoined(
    routerId: string,
    joined: readonly Present[],
    networkName: (id: string | null) => string | null
): Notice[] {
    const byNetwork = new Map<string | null, number>();
    for (const one of joined) byNetwork.set(one.networkId, (byNetwork.get(one.networkId) ?? 0) + 1);
    return [...byNetwork].map(([id, count]) => ({
        event: "network.routerNewDevice" as const,
        routerId,
        names: [],
        count,
        downMs: null,
        networkName: networkName(id)
    }));
}

/** Seconds, minutes or hours, whichever reads best. */
export function span(ms: number): { value: number; unit: "seconds" | "minutes" | "hours" } {
    const seconds = Math.max(1, Math.round(ms / 1000));
    if (seconds < 120) return { value: seconds, unit: "seconds" };
    if (seconds < 7200) return { value: Math.round(seconds / 60), unit: "minutes" };
    return { value: Math.round(seconds / 3600), unit: "hours" };
}

/* ---------------------------------------------------------------- restarts */

/** A boot time later than the one known by more than this is a restart, not a clock drifting. */
export const REBOOT_SLACK_MS = 120_000;

export const bootsSchema = z.record(z.string(), z.number());
export type Boots = z.infer<typeof bootsSchema>;

/**
 * Which of these restarted since the last pass, from how long each says it has
 * been up. One not seen this pass keeps its boot time, so a restart made while it
 * was not answering is still told.
 */
export function restarts(
    before: Boots,
    uptimes: ReadonlyMap<string, number>,
    now: number
): { next: Boots; restarted: string[] } {
    const next: Boots = { ...before };
    const restarted: string[] = [];
    for (const [key, seconds] of uptimes) {
        const booted = now - seconds * 1000;
        const known = before[key];
        if (known !== undefined && booted - known > REBOOT_SLACK_MS) restarted.push(key);
        next[key] = booted;
    }
    return { next, restarted };
}

/** One notice per router that restarted, and one per router for its access points. */
export function groupRestarts(
    restarted: readonly string[],
    nameOf: (key: string) => string
): Notice[] {
    const groups = new Map<string, { event: AlertEvent; routerId: string; names: string[] }>();
    for (const key of restarted) {
        const parts = keyOf(key);
        if (!parts || parts.subject === "line") continue;
        const event: AlertEvent =
            parts.subject === "router" ? "network.routerRebooted" : "network.routerApRebooted";
        const id = `${event}:${parts.scope}`;
        const found = groups.get(id) ?? { event, routerId: parts.scope, names: [] };
        found.names.push(nameOf(key));
        groups.set(id, found);
    }
    return [...groups.values()].map((one) => ({
        event: one.event,
        routerId: one.routerId,
        names: one.names.slice(0, MAX_NAMES),
        count: one.names.length,
        downMs: null,
        networkName: null
    }));
}

/* ----------------------------------------------------------------- outages */

/** Outages kept per router. */
export const MAX_OUTAGES = 10;
export const outagesKey = (routerId: string) => `router.lines.outages.${routerId}`;

export const outagesSchema = z.array(
    z.object({ line: z.string(), from: z.number(), to: z.number().nullable() })
);
export type Outage = z.infer<typeof outagesSchema>[number];

export function parseOutages(raw: string | null): Outage[] {
    if (!raw) return [];
    try {
        const parsed = outagesSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

/**
 * The outage lists that change between two passes, by router, newest first. Read
 * from the watches rather than the notices: a drop kept quiet is still recorded.
 */
export function outageChanges(
    before: Watches,
    next: Watches,
    held: ReadonlyMap<string, readonly Outage[]>,
    now: number
): Map<string, Outage[]> {
    const changed = new Map<string, Outage[]>();
    for (const [key, watch] of Object.entries(next)) {
        const parts = keyOf(key);
        const was = before[key];
        if (parts?.subject !== "line" || !was || was.up === watch.up) continue;
        const list = changed.get(parts.scope) ?? [...(held.get(parts.scope) ?? [])];
        if (!watch.up) list.unshift({ line: parts.name, from: now, to: null });
        else {
            const open = list.findIndex((one) => one.line === parts.name && one.to === null);
            if (open >= 0) list[open] = { ...list[open]!, to: now };
        }
        changed.set(parts.scope, list.slice(0, MAX_OUTAGES));
    }
    return changed;
}
