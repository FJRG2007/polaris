/**
 * Who a network lets in, and timed access, as the Router screens use them.
 *
 * Decisions (a rule by device kind, "only approved devices", who was approved or
 * refused, timed access) are kept with the device policies and written to the router
 * through the same single path (`policies.commit`): the router is written first, the
 * decisions are kept only once that held, and a router sync brings addresses that
 * moved back in. Everything that makes a rule work lives on the router, so none of
 * it depends on Polaris being up.
 *
 * A device is a guess (`device-kind.ts`) that a renamed device or a random address
 * defeats: the screens say so, and the strict mode is the one that cannot be fooled.
 *
 * Server-only.
 */

import * as shapes from "./shapes";
import * as records from "./records";
import { namesOf } from "../networks";
import { accessContext } from "./context";
import { repeaterSize } from "./repeaters";
import { commit } from "../clients/policies";
import type { Transport } from "../transport";
import { storedPlan } from "../network-service";
import * as store from "../clients/policy-store";
import { holdsAddress, type Client } from "../clients/merge";
import { forgetClients, readClients } from "../clients/service";
import { EquipmentRefusal, findRouter, routerOf } from "../service";
import { refuseProtected, refuseSelf, type ChangeOutcome } from "../clients/apply";

/** Devices listed on a screen at once, per list: the counts say how many there are. */
export const LIST_LIMIT = 200;

const BLANK: store.NetworkAccess = store.networkAccessSchema.parse({});

export interface DeviceRow {
    readonly mac: string;
    readonly name: string;
    readonly vendor: string | null;
    readonly ip: string | null;
    readonly kind: Client["device"]["kind"];
    readonly os: Client["device"]["os"];
    readonly model: string | null;
    readonly basis: Client["device"]["basis"];
    readonly online: boolean;
    readonly lastSeen: string | null;
    /** More than one address behind this one MAC: it looks like a repeater, and this is how many devices. */
    readonly behind: number;
    readonly randomMac: boolean;
}

const rowOf = (client: Client): DeviceRow => ({
    mac: client.mac,
    name: client.name,
    vendor: client.vendor,
    ip: client.ip,
    kind: client.device.kind,
    os: client.device.os,
    model: client.device.model,
    basis: client.device.basis,
    online: client.online,
    lastSeen: client.lastSeen,
    behind: repeaterSize(client),
    randomMac: client.privateMac
});

export interface NetworkAccessView {
    readonly kinds: store.NetworkAccess["kinds"];
    readonly strict: boolean;
    /** Devices waiting for a decision, refused by kind, refused by hand, approved: each a window onto its list. */
    readonly waiting: DeviceRow[];
    readonly refusedKind: DeviceRow[];
    readonly denied: DeviceRow[];
    readonly approved: DeviceRow[];
    readonly counts: Record<"waiting" | "refusedKind" | "denied" | "approved" | "allowed", number>;
    readonly limited: boolean;
}

/** One network's rule and who stands where under it, from the devices read now. */
export async function readNetworkAccess(
    routerId: string,
    networkId: string,
    transport?: Transport
): Promise<NetworkAccessView> {
    shapes.ruleInputSchema.shape.networkId.parse(networkId);
    const [held, read, context] = await Promise.all([
        store.readStore(routerId),
        readClients(routerId, { transport }),
        accessContext(routerId)
    ]);
    const rule = store.accessOf(held).networks[networkId] ?? BLANK;
    const here = read.clients.filter((one) => !one.line && one.network?.id === networkId);
    const lists: Record<records.Standing, Client[]> = {
        allowed: [],
        waiting: [],
        refusedKind: [],
        denied: []
    };
    const granted = new Set(store.accessOf(held).grants.map((one) => one.mac));
    for (const client of here)
        lists[records.standingOf(rule, client, context.exempt, granted)].push(client);
    const approved = here.filter((one) => one.mac in rule.approved);
    // Waiting devices that are online come first: they are the ones someone is standing in front of.
    const recent = (a: Client, b: Client) =>
        Number(b.online) - Number(a.online) || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? "");
    const page = (list: Client[]) => list.sort(recent).slice(0, LIST_LIMIT).map(rowOf);
    return {
        kinds: rule.kinds,
        strict: rule.strict,
        waiting: page(lists.waiting),
        refusedKind: page(lists.refusedKind),
        denied: page(lists.denied),
        approved: page(approved),
        counts: {
            waiting: lists.waiting.length,
            refusedKind: lists.refusedKind.length,
            denied: lists.denied.length,
            approved: Object.keys(rule.approved).length,
            allowed: lists.allowed.length
        },
        limited: read.limited
    };
}

/** The network must be one of the router's own plan. */
async function networkOf(routerId: string, networkId: string) {
    const found = (await storedPlan(routerId)).networks.find((one) => one.id === networkId);
    if (!found) throw new EquipmentRefusal("missing");
    return found;
}

const withRule = (
    current: store.PolicyStore,
    networkId: string,
    change: (rule: store.NetworkAccess) => store.NetworkAccess
): store.PolicyStore => {
    const access = store.accessOf(current);
    const rule = change(access.networks[networkId] ?? BLANK);
    return { ...current, access: { ...access, networks: { ...access.networks, [networkId]: rule } } };
};

/**
 * Sets a network's rule: which kinds it lets in and whether new devices wait. Turning
 * the waiting on approves everything connected now (unless told not to), and always the
 * device the operator is using, so switching it on never cuts anyone off by surprise.
 */
export async function saveRule(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = shapes.ruleInputSchema.parse(input);
    await findRouter(parsed.routerId);
    const network = await networkOf(parsed.routerId, parsed.networkId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    const held = await store.readStore(parsed.routerId);
    const before = store.accessOf(held).networks[parsed.networkId] ?? BLANK;
    const here = read.clients.filter((one) => !one.line && one.network?.id === parsed.networkId);
    const self = here.find((one) => holdsAddress(one, selfIp));
    // The operator's own device is never left out by a kind rule unless they said so.
    if (self && parsed.kinds && !parsed.kinds.includes(self.device.kind) && !parsed.confirmSelf)
        throw new EquipmentRefusal("clientSelf");
    const now = Date.now();
    const kinds = parsed.kinds && parsed.kinds.length > 0 ? [...new Set(parsed.kinds)] : null;
    try {
        return await commit(parsed.routerId, read, transport, (current) =>
            withRule(current, parsed.networkId, (rule) => {
                const approved = { ...rule.approved };
                const turningOn = parsed.strict && !before.strict;
                if (turningOn && parsed.approveCurrent)
                    for (const client of here) approved[client.mac] ??= { at: now };
                if (parsed.strict && self) approved[self.mac] ??= { at: now };
                return {
                    ...rule,
                    kinds,
                    strict: parsed.strict,
                    approved,
                    iface: namesOf(network).vlanInterface
                };
            })
        );
    } finally {
        forgetClients(parsed.routerId);
    }
}

/** Approves, refuses or forgets devices on one network, one or many at once. */
export async function decide(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = shapes.decideInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    const network = await networkOf(parsed.routerId, parsed.networkId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    const macs = [...new Set(parsed.macs)];
    if (parsed.decision === "deny")
        for (const mac of macs) {
            const client = read.clients.find((one) => one.mac === mac);
            if (!client) continue;
            await refuseProtected(client, stored.host);
            refuseSelf(client, selfIp, false);
        }
    const now = Date.now();
    try {
        return await commit(parsed.routerId, read, transport, (current) =>
            withRule(current, parsed.networkId, (rule) => {
                const approved = { ...rule.approved };
                const denied = new Set(rule.denied);
                for (const mac of macs) {
                    delete approved[mac];
                    denied.delete(mac);
                    if (parsed.decision === "approve") approved[mac] = { at: now };
                    if (parsed.decision === "deny") denied.add(mac);
                }
                if (denied.size > shapes.MAX_DECIDED || Object.keys(approved).length > shapes.MAX_DECIDED)
                    throw new EquipmentRefusal("policyTooMany");
                return {
                    ...rule,
                    approved,
                    denied: [...denied].sort(),
                    iface: namesOf(network).vlanInterface
                };
            })
        );
    } finally {
        forgetClients(parsed.routerId);
    }
}

/** The approved devices of a network as CSV: MAC, name, kind, when approved. */
export async function exportApproved(
    routerId: string,
    networkId: string,
    transport?: Transport
): Promise<string> {
    shapes.ruleInputSchema.shape.networkId.parse(networkId);
    const [held, read] = await Promise.all([
        store.readStore(routerId),
        readClients(routerId, { transport })
    ]);
    const rule = store.accessOf(held).networks[networkId] ?? BLANK;
    const known = new Map(read.clients.map((one) => [one.mac, one]));
    // A cell never starts with a character a spreadsheet would run as a formula.
    const cell = (value: string) => {
        const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
        return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = Object.entries(rule.approved)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([mac, one]) => {
            const client = known.get(mac);
            return [mac, client?.name ?? "", client?.device.kind ?? "", new Date(one.at).toISOString()]
                .map(cell)
                .join(",");
        });
    return ["mac,name,kind,approved", ...lines].join("\n");
}

/* ------------------------------------------------------------- timed access */

export interface GrantView extends store.Grant {
    readonly state: ReturnType<typeof records.grantState>;
    /** The device's name, when the router has seen it. */
    readonly name: string;
}

/** The router's own clock, as a stamp; null when it cannot be read. */
export async function readClock(routerId: string, transport?: Transport): Promise<string | null> {
    const router = routerOf(await findRouter(routerId), transport);
    return records.clockStamp(await router.one("/system/clock").catch(() => null));
}

export async function listGrants(
    routerId: string,
    transport?: Transport
): Promise<{ grants: GrantView[]; clock: string | null }> {
    const [held, read, clock] = await Promise.all([
        store.readStore(routerId),
        readClients(routerId, { transport }),
        readClock(routerId, transport)
    ]);
    const names = new Map(read.clients.map((one) => [one.mac, one.name]));
    const grants = store
        .accessOf(held)
        .grants.map((one) => ({
            ...one,
            state: records.grantState(one, clock),
            name: names.get(one.mac) ?? ""
        }))
        .sort((a, b) => a.start.localeCompare(b.start));
    return { grants, clock };
}

/**
 * Gives a device internet from one date-time to another (and, optionally, only at set
 * hours of the week). Outside it the device has no internet; the local network stays.
 * The router ends it on its own.
 */
export async function saveGrant(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<{ outcome: ChangeOutcome; id: string }> {
    const parsed = shapes.grantInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    const client = read.clients.find((one) => one.mac === parsed.mac);
    if (client) {
        await refuseProtected(client, stored.host);
        // Until its dates begin the device has no internet: not the operator's own, unless they said so.
        if (!parsed.confirmSelf) refuseSelf(client, selfIp, false);
    }
    const id = parsed.id ?? crypto.randomUUID();
    const grant: store.Grant = {
        id,
        mac: parsed.mac,
        label: parsed.label,
        start: parsed.start,
        end: parsed.end,
        hours: parsed.hours,
        source: "manual"
    };
    try {
        const outcome = await commit(parsed.routerId, read, transport, (current) => {
            const access = store.accessOf(current);
            const exists = access.grants.some((one) => one.id === id);
            if (parsed.id && !exists) throw new EquipmentRefusal("missing");
            if (!exists && access.grants.length >= shapes.MAX_GRANTS)
                throw new EquipmentRefusal("policyTooMany");
            return {
                ...current,
                access: {
                    ...access,
                    grants: exists
                        ? access.grants.map((one) => (one.id === id ? grant : one))
                        : [...access.grants, grant]
                }
            };
        });
        return { outcome, id };
    } finally {
        forgetClients(parsed.routerId);
    }
}

export async function removeGrant(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = shapes.grantRemoveSchema.parse(input);
    await findRouter(parsed.routerId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    try {
        return await commit(parsed.routerId, read, transport, (current) => {
            const access = store.accessOf(current);
            return {
                ...current,
                access: { ...access, grants: access.grants.filter((one) => one.id !== parsed.id) }
            };
        });
    } finally {
        forgetClients(parsed.routerId);
    }
}
