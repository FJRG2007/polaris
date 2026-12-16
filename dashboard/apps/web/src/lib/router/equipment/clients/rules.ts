/**
 * What Polaris writes on a RouterOS router for one device: a rule that drops
 * everything it sends (block) and a simple queue that caps it (rate limit). Pure.
 *
 * Both are Polaris-owned records (comment `polaris:client:<what>:<MAC>`), which is
 * what lets the same reconcile, rollback job and undo script as the networks apply
 * them. The router is the only place they are kept: the desired state is what the
 * router holds now with the one change made, so nothing here can drift from it.
 *
 * Blocking matches the device's MAC address in the `raw` table, ahead of every
 * other rule, so it holds when the device's address changes and drops what the
 * device sends to the internet, to the router and to other networks. It cannot
 * stop what two devices on the same switch say to each other: that never reaches
 * the router.
 */

import { z } from "zod";
import { macOf } from "./merge";
import { ownedKey, type CurrentState, type DesiredState, type OwnedRecord } from "../reconcile";

export const RAW = "/ip/firewall/raw";
export const QUEUE = "/queue/simple";

/** Most devices blocked or capped at once: a household, not a fleet. */
export const MAX_BLOCKED = 256;
export const MAX_LIMITED = 128;
/** A cap, in megabits a second, either way. */
export const LIMIT_MBPS = { min: 1, max: 10_000 } as const;

const PREFIX = "client:";
const blockKey = (mac: string) => `${PREFIX}block:${mac}`;
const limitKey = (mac: string) => `${PREFIX}limit:${mac}`;

export const limitSchema = z.object({
    down: z.number().int("badLimit").min(LIMIT_MBPS.min, "badLimit").max(LIMIT_MBPS.max, "badLimit"),
    up: z.number().int("badLimit").min(LIMIT_MBPS.min, "badLimit").max(LIMIT_MBPS.max, "badLimit")
});
export type Limit = z.infer<typeof limitSchema>;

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
    | {
          readonly kind: "limit";
          readonly mac: string;
          readonly limit: (Limit & { readonly ip: string }) | null;
      };

const WRITABLE: Readonly<Record<string, readonly string[]>> = {
    [RAW]: ["chain", "src-mac-address", "action"],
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

/** What the router holds of ours, then the change: the full set to reconcile to. */
export function desiredRules(current: CurrentState, change: RuleChange): DesiredState {
    const owned = new Map<string, OwnedRecord>();
    for (const menu of [RAW, QUEUE])
        for (const record of current.get(menu) ?? []) {
            const key = ownedKey(record);
            if (key?.startsWith(PREFIX))
                owned.set(key, { menu, key, fields: pick(record, menu) });
        }
    if (change.kind === "block") {
        const key = blockKey(change.mac);
        if (change.on)
            owned.set(key, {
                menu: RAW,
                key,
                fields: { chain: "prerouting", "src-mac-address": change.mac, action: "drop" }
            });
        else owned.delete(key);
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
    return {
        menus: [RAW, QUEUE],
        owned: [...owned.values()],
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
}

/** `5M/20M` as megabits, or null for anything Polaris did not write (`1500k/...`). */
function megabits(text: string | undefined): [number, number] | null {
    const found = /^(\d+)M\/(\d+)M$/.exec(text ?? "");
    return found ? [Number(found[1]), Number(found[2])] : null;
}

export function readRules(raw: readonly Record<string, string>[], queues: readonly Record<string, string>[]): ClientRules {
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
    return { blocked, limits };
}
