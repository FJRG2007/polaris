/**
 * A device sent away for a while: everything it sends is dropped until a time, then
 * it is let back in without anyone doing anything. Pure.
 *
 * The router holds all of it. The drop's own key names the minute it ends, and a
 * scheduler on the router takes the drop and itself away at that minute, so it ends
 * with Polaris down and nothing is kept that could disagree with the router. It
 * repeats every minute until it has run: a router that was off at that minute ends it
 * once it is back. The policies' pass and every later write also take away a drop
 * whose time has passed.
 *
 * Times are the router's own clock, to the minute.
 */

import { macOf } from "./merge";
import * as rules from "./rules";
import type { RosRecord } from "../routeros";
import { ownedKey, type OwnedRecord } from "../reconcile";
import { SCHEDULER, clockStamp, schedulerAt } from "../access/records";

const KEY = "client:timeout:";
const KEY_FORM =
    /^client:timeout:((?:[0-9A-F]{2}:){5}[0-9A-F]{2}):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/;

const stampMs = (stamp: string) => Date.parse(`${stamp}:00Z`);

export interface Timeout {
    readonly mac: string;
    /** When it ends, on the router's clock (`2026-12-22T18:05`). */
    readonly end: string;
}

/** The time-out a record's key names, or null for any other key. */
export function timeoutOf(key: string | null | undefined): Timeout | null {
    const found = KEY_FORM.exec(key ?? "");
    const mac = found ? macOf(found[1]) : null;
    return found && mac ? { mac, end: found[2]! } : null;
}

/** Every time-out among the router's raw rules. */
export function timeoutsIn(raw: readonly RosRecord[]): Timeout[] {
    return raw.flatMap((record) => {
        const found = record.disabled === "true" ? null : timeoutOf(ownedKey(record));
        return found ? [found] : [];
    });
}

/**
 * The end of a time-out that starts now. The clock is read to the minute, so one is
 * added: it never lasts less than was asked.
 */
export function endOf(now: string, minutes: number): string {
    return new Date(stampMs(now) + (minutes + 1) * 60_000).toISOString().slice(0, 16);
}

/** The drop, and the scheduler that takes it away at its end. */
export function timeoutRecords({ mac, end }: Timeout): OwnedRecord[] {
    const at = schedulerAt(end);
    const name = `polaris-timeout-${mac.replace(/:/g, "").toLowerCase()}`;
    const key = `${KEY}${mac}:${end}`;
    const twin = `client:v6:${key.slice("client:".length)}`;
    return [
        {
            menu: rules.RAW,
            key,
            fields: { chain: "prerouting", "src-mac-address": mac, action: "drop" }
        },
        {
            menu: SCHEDULER,
            // The same record whatever the end: RouterOS takes a scheduler's name once.
            key: `client:timeout-end:${mac}`,
            fields: {
                name,
                "start-date": at.date,
                "start-time": at.time,
                interval: "1m",
                "on-event": [
                    `/ip firewall raw remove [find where comment="polaris:${key}"]`,
                    `:do { /ipv6 firewall raw remove [find where comment="polaris:${twin}"] } on-error={}`,
                    `/system scheduler remove [find where name="${name}"]`
                ].join("\n")
            }
        }
    ];
}

/**
 * Which devices are out and until when, as ISO times of this server: the router's
 * clock may be in another zone or simply wrong, so what is carried over is how long
 * is left. One that has ended is left out; with no clock to read, none can be told.
 */
export function timeoutsUntil(
    timeouts: readonly Timeout[],
    clock: RosRecord | null | undefined,
    now: number
): Record<string, string> {
    const stamp = clockStamp(clock);
    if (stamp === null) return {};
    const seconds = Number(/^\d{2}:\d{2}:(\d{2})/.exec(clock?.time ?? "")?.[1] ?? 0);
    const out: Record<string, string> = {};
    for (const one of timeouts) {
        const left = stampMs(one.end) - stampMs(stamp) - seconds * 1000;
        if (left > 0) out[one.mac] = new Date(now + left).toISOString();
    }
    return out;
}
