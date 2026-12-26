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
import { endOf, timeoutOf, timeoutRecords, timeoutsIn, type Timeout } from "./timeouts";
import { DAYS, PRIVATE_RANGES, type Limit, type Restriction, type Schedule } from "./shapes";
import { accessOf, type PolicyStore } from "./policy-store";
import {
    ACCESS_KEYS,
    NETWORK_DROP,
    SCHEDULER,
    SCHEDULER_WRITABLE,
    accessRecords
} from "../access/records";
import { clockText, parseFirewallTime, timeOf } from "../firewall-time";
import { ownedKey, type CurrentState, type DesiredState, type OwnedRecord } from "../reconcile";

export {
    DAYS,
    limitSchema,
    LIMIT_MBPS,
    MAX_DESTINATIONS,
    restrictionSchema,
    scheduleSchema
} from "./shapes";
export type { Day, Limit, Restriction, Schedule } from "./shapes";
export { timeOf };

export const RAW = "/ip/firewall/raw";
export const QUEUE = "/queue/simple";
export const ADDRESS_LIST = "/ip/firewall/address-list";
/** The local ranges, as one list: "no internet" is a drop on what is not in it. */
export const PRIVATE_LIST = "polaris-private";
/**
 * The same rules for IPv6, in the IPv6 firewall's own menus: the matchers used
 * (`src-mac-address`, `src-address-list`, a negated `dst-address-list`, `time`) are
 * all properties of `/ipv6/firewall/raw` as well. Without them a device cut off or
 * kept from the internet would simply use its IPv6 address.
 */
export const RAW6 = "/ipv6/firewall/raw";
export const ADDRESS_LIST6 = "/ipv6/firewall/address-list";
export const PRIVATE_LIST6 = "polaris-private6";
/** Unique-local, link-local and multicast: what "internet only" leaves open, so neighbor discovery still works. */
export const PRIVATE_RANGES6 = ["fc00::/7", "fe80::/10", "ff00::/8"] as const;
const V6 = "client:v6:";

/** Safety ceilings on what Polaris writes in one go: far above a building, below what makes a router stall. */
export const MAX_BLOCKED = 20_000;
export const MAX_LIMITED = 20_000;
/** Raw rules in all: a block is one, a restriction at most 2 x 8, a policy the same. */
export const MAX_RAW_RULES = 100_000;
/** Queues in all: a device's own cap and a policy's, each its own record. */
export const MAX_QUEUES = 50_000;

/** The ranges that are the local network: what an "internet only" restriction leaves open. */
export { PRIVATE_RANGES };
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
    /** Sent away for so many minutes from now, on the router's clock; null lets it back in. */
    | { readonly kind: "timeout"; readonly mac: string; readonly minutes: number | null }
    | { readonly kind: "restrict"; readonly mac: string; readonly restriction: Restriction | null }
    | {
          readonly kind: "limit";
          readonly mac: string;
          readonly limit: (Limit & { readonly ip: string }) | null;
      };

/** The rule windows a schedule comes to: one, or two when it runs past midnight. */
export function windowsOf(schedule: Schedule): { part: "a" | "b"; time: string }[] {
    if (schedule.from < schedule.to)
        return [{ part: "a", time: timeOf(schedule.from, schedule.to, schedule.days) }];
    // The evening on the chosen days, then the small hours of the days after them.
    const next = schedule.days.map((day) => DAYS[(DAYS.indexOf(day) + 1) % 7]!);
    const windows: { part: "a" | "b"; time: string }[] = [
        { part: "a", time: timeOf(schedule.from, "23:59:59", schedule.days) }
    ];
    if (schedule.to !== "00:00")
        windows.push({ part: "b", time: timeOf("00:00", schedule.to, next) });
    return windows;
}

const WRITABLE: Readonly<Record<string, readonly string[]>> = {
    [RAW]: [
        "chain",
        "src-mac-address",
        "src-address-list",
        "dst-address",
        "dst-address-list",
        "in-interface",
        "time",
        "action"
    ],
    [SCHEDULER]: SCHEDULER_WRITABLE,
    [QUEUE]: ["name", "target", "max-limit"],
    [ADDRESS_LIST]: ["list", "address"],
    [RAW6]: [
        "chain",
        "src-mac-address",
        "src-address-list",
        "dst-address-list",
        "in-interface",
        "time",
        "action"
    ],
    [ADDRESS_LIST6]: ["list", "address"]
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

/** A policy's address list on the router: its own, named by its id. */
export function listName(policyId: string): string {
    return `polaris-p-${policyId.replace(/-/g, "").slice(0, 12)}`;
}

const policyKeyOf = (policyId: string) =>
    `${PREFIX}policy:${policyId.replace(/-/g, "").slice(0, 12)}:`;
/** Named by the address, not the device: a list holds each address once, whoever has it. */
const memberKey = (policyId: string, address: string) =>
    `pm:${policyId.replace(/-/g, "").slice(0, 12)}:${address}`;
const policyLimitKey = (mac: string) => `${PREFIX}plimit:${mac}`;

/** Keys the policies derive from the stored policies, never carried over from the router. */
const DERIVED = [
    `${PREFIX}policy:`,
    `${PREFIX}pm:`,
    `${PREFIX}plimit:`,
    `${PREFIX}private:`,
    ...ACCESS_KEYS
];

/**
 * The raw rules a restriction is, for whoever `source` selects (one MAC, or a
 * policy's address list). "No internet" drops what is not the local network: one
 * rule on the shared list of private ranges, never an `accept` exception, so rules
 * from a device's own restriction and its policy add up and the stricter wins.
 */
function restrictionRecords(
    keyBase: string,
    source: Readonly<Record<string, string>>,
    one: Restriction
): OwnedRecord[] {
    const base = { chain: "prerouting", ...source };
    const windows = one.schedule ? windowsOf(one.schedule) : [{ part: "a" as const, time: "" }];
    const targets = one.scope === "destinations" ? one.destinations : [null];
    const records: OwnedRecord[] = [];
    for (const window of windows)
        targets.forEach((destination, index) =>
            records.push({
                menu: RAW,
                key: `${keyBase}${one.scope}:${window.part}:${index}`,
                fields: {
                    ...base,
                    ...(destination ? { "dst-address": destination } : {}),
                    ...(one.scope === "internet" ? { "dst-address-list": `!${PRIVATE_LIST}` } : {}),
                    ...(window.time === "" ? {} : { time: window.time }),
                    action: "drop"
                }
            })
        );
    return records;
}

/**
 * What the stored policies come to on the router: for each, rules that match its
 * list (a handful, however many devices belong to it), one list entry per address
 * of each member, and a queue per capped member. A member with no address is not
 * written until it has one; a device's own cap replaces its policy's.
 */
export function policyRecords(store: PolicyStore, ownLimits: ReadonlySet<string>): OwnedRecord[] {
    const records: OwnedRecord[] = [];
    for (const policy of store.policies) {
        if (!policy.restriction && !policy.limit) continue;
        const list = listName(policy.id);
        if (policy.restriction)
            records.push(
                ...restrictionRecords(
                    policyKeyOf(policy.id),
                    { "src-address-list": list },
                    policy.restriction
                )
            );
        for (const [mac, member] of Object.entries(store.members)) {
            if (member.policy !== policy.id || member.ips.length === 0) continue;
            if (policy.restriction)
                for (const address of member.ips)
                    records.push({
                        menu: ADDRESS_LIST,
                        key: `${PREFIX}${memberKey(policy.id, address)}`,
                        fields: { list, address }
                    });
            if (policy.limit && !ownLimits.has(mac))
                records.push({
                    menu: QUEUE,
                    key: policyLimitKey(mac),
                    fields: {
                        name: queueName(mac),
                        target: member.ips.map((address) => `${address}/32`).join(","),
                        "max-limit": maxLimit(policy.limit)
                    }
                });
        }
    }
    return records;
}

/** Blocks first, then everything else: a block is absolute. */
function rank(key: string): number {
    return key.startsWith(blockKey("")) ? 0 : 1;
}

/** The address-list names the router may hold of the policies': read them to know what is there. */
export function listsOf(...stores: readonly PolicyStore[]): string[] {
    return [...new Set(stores.flatMap((store) => store.policies.map((one) => listName(one.id))))];
}

/**
 * What the router holds of ours, then the change(s): the full set to reconcile to.
 * With `policies`, what they come to is derived afresh and replaces whatever the
 * router holds of it, so a policy is never left half applied.
 */
export function desiredRules(
    current: CurrentState,
    changes: RuleChange | readonly RuleChange[],
    policies?: PolicyStore,
    /** The router has the IPv6 package: every drop is written for IPv6 as well. */
    v6 = false,
    /** The router's own clock (`YYYY-MM-DDTHH:mm`), which timed access and time-outs are measured on. */
    now: string | null = null
): DesiredState {
    const owned = new Map<string, OwnedRecord>();
    for (const menu of [RAW, QUEUE])
        for (const record of current.get(menu) ?? []) {
            const key = ownedKey(record);
            if (!key?.startsWith(PREFIX)) continue;
            if (policies && DERIVED.some((prefix) => key.startsWith(prefix))) continue;
            owned.set(key, { menu, key, fields: pick(record, menu) });
        }
    const letBack = (mac: string) => {
        for (const key of [...owned.keys()]) if (timeoutOf(key)?.mac === mac) owned.delete(key);
    };
    for (const change of "kind" in changes ? [changes] : changes) {
        if (change.kind === "timeout") {
            letBack(change.mac);
            if (change.minutes !== null && now !== null)
                for (const record of timeoutRecords({
                    mac: change.mac,
                    end: endOf(now, change.minutes)
                }))
                    owned.set(record.key, record);
        } else if (change.kind === "block") {
            // A block, or taking one off, settles it: no time-out is left behind either.
            letBack(change.mac);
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
                if (key.startsWith(denyKey(change.mac))) owned.delete(key);
            if (change.restriction)
                for (const record of restrictionRecords(
                    denyKey(change.mac),
                    { "src-mac-address": change.mac },
                    change.restriction
                ))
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
    // Every time-out still running keeps its scheduler; one whose time has passed goes.
    for (const key of [...owned.keys()]) {
        const out = timeoutOf(key);
        if (!out) continue;
        if (now !== null && out.end <= now) owned.delete(key);
        else for (const record of timeoutRecords(out)) owned.set(record.key, record);
    }
    if (policies) {
        const ownLimits = new Set(
            [...owned.keys()]
                .filter((key) => key.startsWith(limitKey("")))
                .map((key) => key.slice(limitKey("").length))
        );
        for (const record of policyRecords(policies, ownLimits)) owned.set(record.key, record);
    }
    const access = policies ? accessRecords(accessOf(policies), now) : null;
    for (const record of access?.v4 ?? []) owned.set(record.key, record);
    const all = [...owned.values()];
    const raws = all.filter((one) => one.menu === RAW);
    // The shared list of local ranges exists exactly while some rule needs it.
    const needsPrivate = raws.some((one) => one.fields["dst-address-list"] === `!${PRIVATE_LIST}`);
    const entries: OwnedRecord[] = [
        ...all.filter((one) => one.menu === ADDRESS_LIST),
        ...(needsPrivate
            ? PRIVATE_RANGES.map((range) => ({
                  menu: ADDRESS_LIST,
                  key: `${PREFIX}private:${range}`,
                  fields: { list: PRIVATE_LIST, address: range }
              }))
            : [])
    ];
    const sorted = raws.sort((a, b) => rank(a.key) - rank(b.key));
    const mirrored = v6 ? mirror6(sorted, policies, needsPrivate) : { raws: [], entries: [] };
    const scheduled = [
        ...all.filter((one) => one.menu === SCHEDULER),
        ...(access?.scheduled ?? [])
    ];
    return {
        menus: [
            RAW,
            QUEUE,
            ADDRESS_LIST,
            ...(policies ? [SCHEDULER] : []),
            ...(v6 ? [RAW6, ADDRESS_LIST6] : [])
        ],
        // Array sort is stable: a device's own rules keep the order they were made in.
        owned: [
            ...sorted,
            ...all.filter((one) => one.menu === QUEUE),
            ...entries,
            ...scheduled,
            ...mirrored.raws,
            ...mirrored.entries,
            ...(v6 ? (access?.v6 ?? []) : [])
        ],
        foreign: [],
        // Read top down: ours go ahead of the operator's, or theirs would win. Among
        // themselves the order is free, since every rule of ours is a drop and no two
        // queues share a device, so one change never rewrites the others' records.
        ordered: [],
        ahead: [RAW, QUEUE, ...(v6 ? [RAW6] : [])],
        lists: [ADDRESS_LIST, ...(v6 ? [ADDRESS_LIST6] : [])],
        // The queues menu is shared with the Queues screen's own (`queue:`): a device's
        // apply only ever reconciles the caps it owns.
        scope: {
            [ADDRESS_LIST]: PREFIX,
            [ADDRESS_LIST6]: PREFIX,
            [QUEUE]: PREFIX,
            [SCHEDULER]: PREFIX
        },
        writable: WRITABLE
    };
}

/**
 * The IPv6 twin of every drop: the same match on the device's MAC or the policy's
 * list, `!polaris-private6` for "internet only". A rule that names IPv4 places has
 * no IPv6 twin (those addresses mean nothing there). A policy's list holds each
 * member's IPv6 neighbors, as last read from the router.
 */
function mirror6(
    raws: readonly OwnedRecord[],
    policies: PolicyStore | undefined,
    needsPrivate: boolean
): { raws: OwnedRecord[]; entries: OwnedRecord[] } {
    const out: OwnedRecord[] = [];
    for (const record of raws) {
        // A network's drop names its own interface and lists: it has its own twin.
        if (record.fields["dst-address"] || record.key.startsWith(NETWORK_DROP)) continue;
        const { "dst-address-list": negated, ...rest } = record.fields;
        out.push({
            menu: RAW6,
            key: `${V6}${record.key.slice(PREFIX.length)}`,
            fields:
                negated === undefined
                    ? { ...rest }
                    : { ...rest, "dst-address-list": `!${PRIVATE_LIST6}` }
        });
    }
    const entries = new Map<string, OwnedRecord>();
    const enter = (key: string, list: string, address: string) =>
        entries.set(key, { menu: ADDRESS_LIST6, key, fields: { list, address } });
    if (needsPrivate)
        for (const range of PRIVATE_RANGES6) enter(`${V6}private:${range}`, PRIVATE_LIST6, range);
    for (const policy of policies?.policies ?? []) {
        if (!policy.restriction) continue;
        for (const member of Object.values(policies!.members))
            if (member.policy === policy.id)
                for (const address of member.ip6)
                    enter(`${V6}${memberKey(policy.id, address)}`, listName(policy.id), address);
    }
    return { raws: out, entries: [...entries.values()] };
}

/** What a screen shows of the rules on the router. */
export interface ClientRules {
    /** Uppercase MACs with a block rule. */
    readonly blocked: ReadonlySet<string>;
    /** Devices sent away for a while, with the end on the router's clock; ended ones included. */
    readonly timeouts: readonly Timeout[];
    readonly limits: ReadonlyMap<
        string,
        { readonly up: number; readonly down: number; readonly bytes: number | null }
    >;
    /** Uppercase MAC -> what it is kept from, read back from the rules on the router. */
    readonly restrictions: ReadonlyMap<string, Restriction>;
}

/** `5M/20M` as megabits, or null for anything Polaris did not write (`1500k/...`). */
function megabits(text: string | undefined): [number, number] | null {
    const found = /^(\d+)M\/(\d+)M$/.exec(text ?? "");
    return found ? [Number(found[1]), Number(found[2])] : null;
}

/** The window(s) a restriction's drops carry, joined back into one schedule. */
function scheduleOf(evening: string | undefined, morning: string | undefined): Schedule | null {
    const first = evening ? parseFirewallTime(evening) : null;
    if (!first) return null;
    const second = morning ? parseFirewallTime(morning) : null;
    const clock = (seconds: number) => clockText(seconds).slice(0, 5);
    // A window that ends at the last second of the day is one that runs to midnight.
    const to = second ? second.to : first.to >= 86_399 ? 0 : first.to;
    return { days: [...first.days], from: clock(first.from), to: clock(to) };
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
            counted.length === 2 && counted.every(Number.isFinite)
                ? counted[0]! + counted[1]!
                : null;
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
            ? /^client:deny:([0-9A-Fa-f:]{17}):(internet|everything|destinations):([ab]):\d+$/.exec(
                  key
              )
            : null;
        const mac = found ? macOf(found[1]) : null;
        if (!found || !mac || record.disabled === "true") continue;
        const group = groups.get(mac) ?? {
            scope: found[2] as Group["scope"],
            destinations: [],
            times: {}
        };
        groups.set(mac, group);
        // Both windows name the same destinations; one reading is enough.
        if (record["dst-address"] && found[3] === "a")
            group.destinations.push(record["dst-address"]);
        if (record.time) group.times[found[3]!] = record.time;
    }
    const restrictions = new Map<string, Restriction>();
    for (const [mac, group] of groups)
        restrictions.set(mac, {
            scope: group.scope,
            destinations: group.destinations,
            schedule: scheduleOf(group.times.a, group.times.b)
        });
    return { blocked, timeouts: timeoutsIn(raw), limits, restrictions };
}
