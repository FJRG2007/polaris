/**
 * What Polaris writes on a RouterOS router so a network lets in only who it should,
 * and so timed access ends by itself. Pure; every record is asserted in a test.
 *
 * Who a network lets in is one address list per network plus one drop: traffic that
 * enters on the network's VLAN interface, is not from a listed address and is
 * headed past the local ranges, is dropped in `raw`. The local network and the router
 * itself stay reachable, so a device that waits can still reach Polaris. The lists
 * hold what `deriveMembers` works out of the operator's decisions and the devices
 * seen (the sync keeps them current as leases move); the rules live on the router,
 * so a Polaris restart changes nothing.
 *
 * Timed access is a drop on the device's MAC that is switched off for the dates it
 * may use the network. Two one-shot schedulers on the router switch it off at the
 * start and on again at the end, so the end holds with Polaris down. Weekly hours
 * are a drop on the hours outside them, which the router's own firewall clock
 * decides. The state is also written to match "now" on every apply, so a router
 * that missed a scheduler (it was off) is put right the next time Polaris writes.
 */

import type { Hours } from "./shapes";
import * as rules from "../clients/rules";
import type { RosRecord } from "../routeros";
import type { Client } from "../clients/merge";
import type { OwnedRecord } from "../reconcile";
import { WEEK_DAYS, timeOf } from "../firewall-time";
import type { AccessStore, Grant, NetworkAccess } from "../clients/policy-store";

export const SCHEDULER = "/system/scheduler";
const NET = "client:acc:net:";
const NET6 = "client:v6:acc:net:";
/** Key prefixes of everything derived from the stored access rules, never carried over from the router. */
export const ACCESS_KEYS = ["client:acc:", "client:an:"] as const;
/** The key of a network's drop: the one record of the access rules that names IPv4 matchers. */
export const NETWORK_DROP = NET;

export const SCHEDULER_WRITABLE = ["name", "start-date", "start-time", "interval", "on-event"] as const;

/** The address list of who a network lets in. */
export const netList = (networkId: string) => `polaris-n-${networkId}`;
const grantKey = (grant: Pick<Grant, "id">) => grant.id.replace(/-/g, "").slice(0, 12);

/* --------------------------------------------------------------- who is let in */

export interface Addresses {
    readonly ips: string[];
    readonly ip6: string[];
}

/** The clients on `networkId`'s side of the router, not behind a provider-facing port. */
const onNetwork = (client: Client, networkId: string) =>
    !client.line && client.network?.id === networkId;

/**
 * Who a network lets in now: devices whose kind is allowed and, when it is strict,
 * that were approved; never one that was refused. `exempt` are the devices the
 * network stands on (its access points): always let in. An unapproved device that is
 * offline is left out until it returns; an approved one is kept, so it is let back
 * at once.
 */
export function deriveMembers(
    networkId: string,
    rule: NetworkAccess,
    clients: readonly Client[],
    exempt: ReadonlySet<string>,
    /** Devices with timed access: let in like an approved one, the gate on the router times them. */
    granted: ReadonlySet<string> = new Set()
): Record<string, Addresses> {
    const denied = new Set(rule.denied);
    const out: Record<string, Addresses> = {};
    for (const client of clients) {
        if (!onNetwork(client, networkId)) continue;
        const kept = exempt.has(client.mac);
        const kindOk = rule.kinds === null || rule.kinds.includes(client.device.kind);
        const approved = client.mac in rule.approved || granted.has(client.mac);
        // An approval is an exception to the kind rule: that tablet may join the computers' network.
        const allowed = kept || (!denied.has(client.mac) && (approved || (kindOk && !rule.strict)));
        if (!allowed || (!kept && !approved && !client.online)) continue;
        out[client.mac] = { ips: [...client.ips], ip6: [...client.ip6] };
    }
    return out;
}

/** Where a device stands on a network, for the screen. */
export type Standing = "allowed" | "waiting" | "refusedKind" | "denied";

export function standingOf(
    rule: NetworkAccess,
    client: Pick<Client, "mac" | "device">,
    exempt: ReadonlySet<string>,
    granted: ReadonlySet<string> = new Set()
): Standing {
    if (exempt.has(client.mac)) return "allowed";
    if (rule.denied.includes(client.mac)) return "denied";
    if (client.mac in rule.approved || granted.has(client.mac)) return "allowed";
    if (rule.kinds !== null && !rule.kinds.includes(client.device.kind)) return "refusedKind";
    return rule.strict ? "waiting" : "allowed";
}

/** Whether a network has a rule that writes anything. */
export const isActive = (rule: NetworkAccess) => rule.strict || rule.kinds !== null;

/** The records of every network's rule: the drop and the addresses it lets in. */
export function networkRecords(access: AccessStore): { v4: OwnedRecord[]; v6: OwnedRecord[] } {
    const v4: OwnedRecord[] = [];
    const v6: OwnedRecord[] = [];
    for (const [id, rule] of Object.entries(access.networks)) {
        if (!isActive(rule) || rule.iface === "") continue;
        const list = netList(id);
        const drop = (privateList: string) => ({
            chain: "prerouting",
            "in-interface": rule.iface,
            "src-address-list": `!${list}`,
            "dst-address-list": `!${privateList}`,
            action: "drop"
        });
        v4.push({ menu: rules.RAW, key: `${NET}${id}`, fields: drop(rules.PRIVATE_LIST) });
        v6.push({ menu: rules.RAW6, key: `${NET6}${id}`, fields: drop(rules.PRIVATE_LIST6) });
        const seen = new Set<string>();
        const enter = (family: "v4" | "v6", address: string) => {
            if (seen.has(address)) return;
            seen.add(address);
            (family === "v4" ? v4 : v6).push({
                menu: family === "v4" ? rules.ADDRESS_LIST : rules.ADDRESS_LIST6,
                key: `client:${family === "v4" ? "" : "v6:"}an:${id}:${address}`,
                fields: { list, address }
            });
        };
        for (const address of rule.extra) enter("v4", address);
        for (const member of Object.values(rule.members)) {
            for (const address of member.ips) enter("v4", address);
            for (const address of member.ip6) enter("v6", address);
        }
    }
    return { v4, v6 };
}

/* ---------------------------------------------------------------- timed access */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A scheduler's `start-date` and `start-time` for a stamp (`2026-12-20T15:00`). */
export function schedulerAt(stamp: string): { date: string; time: string } {
    const [date, time] = stamp.split("T") as [string, string];
    const [year, month, day] = date.split("-") as [string, string, string];
    return { date: `${MONTHS[Number(month) - 1]}/${day}/${year}`, time: `${time}:00` };
}

/**
 * The router's clock as a stamp, from `/system/clock` in either date form it prints
 * (`2026-12-20`, `dec/20/2026`); null when it cannot be read, which callers read
 * as "open nothing".
 */
export function clockStamp(record: RosRecord | null | undefined): string | null {
    const date = record?.date ?? "";
    const time = /^(\d{2}):(\d{2})/.exec(record?.time ?? "");
    let day: string | null = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) day = date;
    else {
        const old = /^([a-z]{3})\/(\d{2})\/(\d{4})$/i.exec(date);
        const month = old ? MONTHS.indexOf(old[1]!.toLowerCase()) + 1 : 0;
        if (old && month > 0) day = `${old[3]}-${String(month).padStart(2, "0")}-${old[2]}`;
    }
    return day && time ? `${day}T${time[1]}:${time[2]}` : null;
}

/** The weekly hours' complement: the times of the week the device may not use the network. */
export function closedWindows(hours: Hours): { part: string; time: string }[] {
    const windows = [
        { part: "h0", time: timeOf("00:00", hours.from, hours.days) },
        { part: "h1", time: timeOf(hours.to, "23:59:59", hours.days) }
    ];
    const others = WEEK_DAYS.filter((day) => !hours.days.includes(day));
    if (others.length > 0) windows.push({ part: "h2", time: timeOf("00:00", "23:59:59", others) });
    return windows;
}

const scriptFor = (grant: Grant, disabled: "yes" | "no") =>
    [
        `/ip firewall raw set [find where comment~"^polaris:client:acc:g:${grantKey(grant)}:gate$"] disabled=${disabled}`,
        `:do { /ipv6 firewall raw set [find where comment~"^polaris:client:v6:acc:g:${grantKey(grant)}:gate$"] disabled=${disabled} } on-error={}`
    ].join("\n");

/**
 * One timed access: the gate (a drop on the device's MAC, off while its dates run),
 * the weekly hours' drops, and the schedulers that move the gate at the dates still
 * ahead. `now` is the router's clock; without it nothing is opened.
 */
export function grantRecords(grant: Grant, now: string | null): OwnedRecord[] {
    const key = grantKey(grant);
    const base = {
        chain: "prerouting",
        "src-mac-address": grant.mac,
        "dst-address-list": `!${rules.PRIVATE_LIST}`,
        action: "drop"
    };
    const open = now !== null && now >= grant.start && now < grant.end;
    const out: OwnedRecord[] = [
        {
            menu: rules.RAW,
            key: `client:acc:g:${key}:gate`,
            fields: { ...base, disabled: open ? "yes" : "no" }
        }
    ];
    if (grant.hours)
        for (const window of closedWindows(grant.hours))
            out.push({
                menu: rules.RAW,
                key: `client:acc:g:${key}:${window.part}`,
                fields: { ...base, time: window.time }
            });
    if (now === null) return out;
    const event = (part: string, stamp: string, disabled: "yes" | "no") => {
        if (stamp <= now) return;
        const at = schedulerAt(stamp);
        out.push({
            menu: SCHEDULER,
            key: `client:acc:g:${key}:${part}`,
            fields: {
                name: `polaris-acc-${key}-${part}`,
                "start-date": at.date,
                "start-time": at.time,
                interval: "0s",
                "on-event": scriptFor(grant, disabled)
            }
        });
    };
    event("open", grant.start, "yes");
    event("close", grant.end, "no");
    return out;
}

/** Where a grant stands at `now`. */
export function grantState(
    grant: Pick<Grant, "start" | "end">,
    now: string | null
): "waiting" | "open" | "ended" | "unknown" {
    if (now === null) return "unknown";
    return now < grant.start ? "waiting" : now < grant.end ? "open" : "ended";
}

/** Every record the stored access rules come to, for the router and, when it has IPv6, its twin. */
export function accessRecords(
    access: AccessStore,
    now: string | null
): { v4: OwnedRecord[]; v6: OwnedRecord[]; scheduled: OwnedRecord[] } {
    const nets = networkRecords(access);
    const grants = access.grants.flatMap((one) => grantRecords(one, now));
    return {
        v4: [...nets.v4, ...grants.filter((one) => one.menu === rules.RAW)],
        v6: nets.v6,
        scheduled: grants.filter((one) => one.menu === SCHEDULER)
    };
}
