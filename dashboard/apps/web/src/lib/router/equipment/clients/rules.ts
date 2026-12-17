/**
 * What Polaris writes on a RouterOS router for one device: a rule that drops
 * everything it sends (block) and a simple queue that caps it (rate limit). Pure.
 *
 * Both are Polaris-owned records (comment `polaris:client:<what>:<MAC>`), which is
 * what lets the same reconcile, rollback job and undo script as the networks apply
 * them. The router is the only place they are kept: the desired state is what the
 * router holds now with the one change made, so nothing here can drift from it.
 *
 * A restriction is the middle road between the two: the device may reach the
 * local network but not the internet, or not named destinations, optionally only
 * during a window of the week (no internet at night). It is a few `raw` rules too,
 * ahead of the same operator rules, so it also cuts a connection that is already
 * open when the window starts, which a rule in `filter` would let finish. The time
 * is the router's own clock. A window that crosses midnight is written as two
 * rules, one for the evening and one for the morning after, rather than relying on
 * how a given RouterOS version reads a range whose end comes before its start.
 *
 * Blocking matches the device's MAC address in the `raw` table, ahead of every
 * other rule, so it holds when the device's address changes and drops what the
 * device sends to the internet, to the router and to other networks. It cannot
 * stop what two devices on the same switch say to each other: that never reaches
 * the router.
 */

import { macOf } from "./merge";
import {
    DAYS,
    limitSchema,
    LIMIT_MBPS,
    MAX_DESTINATIONS,
    restrictionSchema,
    scheduleSchema,
    type Day,
    type Limit,
    type Restriction,
    type Schedule
} from "./shapes";

export { DAYS, limitSchema, LIMIT_MBPS, MAX_DESTINATIONS, restrictionSchema, scheduleSchema };
export type { Day, Limit, Restriction, Schedule };
import { ownedKey, type CurrentState, type DesiredState, type OwnedRecord } from "../reconcile";

export const RAW = "/ip/firewall/raw";
export const QUEUE = "/queue/simple";

/** Most devices blocked or capped at once: a household, not a fleet. */
export const MAX_BLOCKED = 256;
export const MAX_LIMITED = 128;
/** Raw rules in all: a block is one, a restriction up to 3 + 2 x 8. */
export const MAX_RAW_RULES = 512;

/** The ranges that are the local network: what an "internet only" restriction leaves open. */
export const PRIVATE_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"] as const;
const PREFIX = "client:";
const blockKey = (mac: string) => `${PREFIX}block:${mac}`;
const limitKey = (mac: string) => `${PREFIX}limit:${mac}`;


/** The queue's name: stable per device, free of anything RouterOS would need quoted. */
export function queueName(mac: string): string {
    return `polaris-${mac.replace(/:/g, "").toLowerCase()}`;
}

/** `max-limit` as RouterOS takes it: upload first, then download. */
export function maxLimit(limit: Limit): string {
    return `${limit.up}M/${limit.down}M`;
}

export type RuleChange =
    | { readonly kind: "block"; readonly mac: string; readonly on: boolean }
    | { readonly kind: "restrict"; readonly mac: string; readonly restriction: Restriction | null }
    | {
          readonly kind: "limit";
          readonly mac: string;
          readonly limit: (Limit & { readonly ip: string }) | null;
      };


/** RouterOS's `time` value: `22:00:00-23:59:59,mon,tue`; all seven days are written as none. */
export function timeOf(from: string, to: string, days: readonly Day[]): string {
    const full = (clockTime: string) => (clockTime.length === 5 ? `${clockTime}:00` : clockTime);
    const range = `${full(from)}-${full(to)}`;
    return days.length === 7 ? range : `${range},${DAYS.filter((day) => days.includes(day)).join(",")}`;
}

/** The rule windows a schedule comes to: one, or two when it runs past midnight. */
export function windowsOf(schedule: Schedule): { part: "a" | "b"; time: string }[] {
    if (schedule.from < schedule.to)
        return [{ part: "a", time: timeOf(schedule.from, schedule.to, schedule.days) }];
    // The evening on the chosen days, then the small hours of the days after them.
    const next = schedule.days.map((day) => DAYS[(DAYS.indexOf(day) + 1) % 7]!);
    const windows: { part: "a" | "b"; time: string }[] = [
        { part: "a", time: timeOf(schedule.from, "23:59:59", schedule.days) }
    ];
    if (schedule.to !== "00:00") windows.push({ part: "b", time: timeOf("00:00", schedule.to, next) });
    return windows;
}

const WRITABLE: Readonly<Record<string, readonly string[]>> = {
    [RAW]: ["chain", "src-mac-address", "dst-address", "time", "action"],
    [QUEUE]: ["name", "target", "max-limit"]
};

function pick(record: Readonly<Record<string, string>>, menu: string): Record<string, string> {
    return Object.fromEntries(
        WRITABLE[menu]!.filter((field) => record[field] !== undefined).map((field) => [
            field,
            record[field]!
        ])
    );
}

const denyKey = (mac: string) => `${PREFIX}deny:${mac}:`;
const allowKey = (mac: string) => `${PREFIX}allow:${mac}:`;

/** The raw rules a restriction is: the private ranges let through, then the drops. */
function restrictionRecords(mac: string, one: Restriction): OwnedRecord[] {
    const base = { chain: "prerouting", "src-mac-address": mac };
    const windows = one.schedule ? windowsOf(one.schedule) : [{ part: "a" as const, time: "" }];
    const records: OwnedRecord[] = [];
    if (one.scope === "internet")
        PRIVATE_RANGES.forEach((range, index) =>
            records.push({
                menu: RAW,
                key: `${allowKey(mac)}${index}`,
                fields: { ...base, "dst-address": range, action: "accept" }
            })
        );
    const targets = one.scope === "destinations" ? one.destinations : [null];
    for (const window of windows)
        targets.forEach((destination, index) =>
            records.push({
                menu: RAW,
                key: `${denyKey(mac)}${one.scope}:${window.part}:${index}`,
                fields: {
                    ...base,
                    ...(destination ? { "dst-address": destination } : {}),
                    ...(window.time === "" ? {} : { time: window.time }),
                    action: "drop"
                }
            })
        );
    return records;
}

/** Blocks first, then a restriction's exceptions, then its drops: an exception only reaches its own drop. */
function rank(key: string): number {
    if (key.startsWith(blockKey(""))) return 0;
    return key.startsWith(`${PREFIX}allow:`) ? 1 : 2;
}

/** What the router holds of ours, then the change(s): the full set to reconcile to. */
export function desiredRules(
    current: CurrentState,
    changes: RuleChange | readonly RuleChange[]
): DesiredState {
    const owned = new Map<string, OwnedRecord>();
    for (const menu of [RAW, QUEUE])
        for (const record of current.get(menu) ?? []) {
            const key = ownedKey(record);
            if (key?.startsWith(PREFIX)) owned.set(key, { menu, key, fields: pick(record, menu) });
        }
    for (const change of "kind" in changes ? [changes] : changes) {
        if (change.kind === "block") {
            const key = blockKey(change.mac);
            if (change.on)
                owned.set(key, {
                    menu: RAW,
                    key,
                    fields: { chain: "prerouting", "src-mac-address": change.mac, action: "drop" }
                });
            else owned.delete(key);
        } else if (change.kind === "restrict") {
            for (const key of [...owned.keys()])
                if (key.startsWith(denyKey(change.mac)) || key.startsWith(allowKey(change.mac)))
                    owned.delete(key);
            if (change.restriction)
                for (const record of restrictionRecords(change.mac, change.restriction))
                    owned.set(record.key, record);
        } else {
            const key = limitKey(change.mac);
            if (change.limit)
                owned.set(key, {
                    menu: QUEUE,
                    key,
                    fields: {
                        name: queueName(change.mac),
                        target: `${change.limit.ip}/32`,
                        "max-limit": maxLimit(change.limit)
                    }
                });
            else owned.delete(key);
        }
    }
    const all = [...owned.values()];
    return {
        menus: [RAW, QUEUE],
        // Array sort is stable: a device's own rules keep the order they were made in.
        owned: [
            ...all.filter((one) => one.menu === RAW).sort((a, b) => rank(a.key) - rank(b.key)),
            ...all.filter((one) => one.menu === QUEUE)
        ],
        foreign: [],
        // Both are read top down: ours go ahead of the operator's, or theirs would win.
        ordered: [RAW, QUEUE],
        writable: WRITABLE
    };
}

/** What a screen shows of the rules on the router. */
export interface ClientRules {
    /** Uppercase MACs with a block rule. */
    readonly blocked: ReadonlySet<string>;
    readonly limits: ReadonlyMap<string, { readonly up: number; readonly down: number; readonly bytes: number | null }>;
    /** Uppercase MAC -> what it is kept from, read back from the rules on the router. */
    readonly restrictions: ReadonlyMap<string, Restriction>;
}

/** `5M/20M` as megabits, or null for anything Polaris did not write (`1500k/...`). */
function megabits(text: string | undefined): [number, number] | null {
    const found = /^(\d+)M\/(\d+)M$/.exec(text ?? "");
    return found ? [Number(found[1]), Number(found[2])] : null;
}

/** RouterOS's `time` back to a window; no day names means every day. */
function windowOf(text: string): { from: string; to: string; days: Day[] } | null {
    const found = /^(\d\d:\d\d):\d\d-(\d\d:\d\d):\d\d(?:,(.+))?$/.exec(text);
    if (!found) return null;
    const named = (found[3] ?? "").split(",");
    // RouterOS prints the days in its own order: the week's order is the one compared.
    const days = DAYS.filter((day) => named.includes(day));
    return { from: found[1]!, to: found[2]!, days: days.length > 0 ? days : [...DAYS] };
}

/** The window(s) a restriction's drops carry, joined back into one schedule. */
function scheduleOf(evening: string | undefined, morning: string | undefined): Schedule | null {
    const first = evening ? windowOf(evening) : null;
    if (!first) return null;
    const second = morning ? windowOf(morning) : null;
    // A window that ends at the last second of the day is one that runs to midnight.
    return { days: first.days, from: first.from, to: second ? second.to : first.to === "23:59" ? "00:00" : first.to };
}

export function readRules(
    raw: readonly Record<string, string>[],
    queues: readonly Record<string, string>[]
): ClientRules {
    const blocked = new Set<string>();
    for (const record of raw) {
        const key = ownedKey(record);
        const mac = key?.startsWith(blockKey("")) ? macOf(key.slice(blockKey("").length)) : null;
        if (mac && record.disabled !== "true") blocked.add(mac);
    }
    const limits = new Map<string, { up: number; down: number; bytes: number | null }>();
    for (const record of queues) {
        const key = ownedKey(record);
        const mac = key?.startsWith(limitKey("")) ? macOf(key.slice(limitKey("").length)) : null;
        const rate = megabits(record["max-limit"]);
        if (!mac || !rate) continue;
        // Counters come as `sent/received`.
        const counted = (record.bytes ?? "").split("/").map(Number);
        const bytes =
            counted.length === 2 && counted.every(Number.isFinite) ? counted[0]! + counted[1]! : null;
        limits.set(mac, { up: rate[0], down: rate[1], bytes });
    }
    interface Group {
        scope: Restriction["scope"];
        destinations: string[];
        times: Record<string, string>;
    }
    const groups = new Map<string, Group>();
    for (const record of raw) {
        const key = ownedKey(record);
        const found = key
            ? /^client:deny:([0-9A-Fa-f:]{17}):(internet|everything|destinations):([ab]):\d+$/.exec(key)
            : null;
        const mac = found ? macOf(found[1]) : null;
        if (!found || !mac || record.disabled === "true") continue;
        const group = groups.get(mac) ?? { scope: found[2] as Group["scope"], destinations: [], times: {} };
        groups.set(mac, group);
        // Both windows name the same destinations; one reading is enough.
        if (record["dst-address"] && found[3] === "a") group.destinations.push(record["dst-address"]);
        if (record.time) group.times[found[3]!] = record.time;
    }
    const restrictions = new Map<string, Restriction>();
    for (const [mac, group] of groups)
        restrictions.set(mac, {
            scope: group.scope,
            destinations: group.destinations,
            schedule: scheduleOf(group.times.a, group.times.b)
        });
    return { blocked, limits, restrictions };
}
