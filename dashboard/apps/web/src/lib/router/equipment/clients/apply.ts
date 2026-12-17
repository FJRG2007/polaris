/**
 * What an operator does to one device: block it, cap its speed, give it a fixed
 * address. Each is written to the router the way a network plan is - the undo
 * script is started on the router first and canceled only once the router
 * answers a new connection - and each can be taken back the same way.
 *
 * A block and a cap are Polaris-owned records (`rules.ts`). A fixed address is a
 * reservation in the network's plan, applied through the plan so the reservation
 * is the same record the networks screen shows and edits; there is no second copy.
 *
 * Server-only.
 */

import { z } from "zod";
import * as merge from "./merge";
import * as rules from "./rules";
import type { Transport } from "../transport";
import { isHostOf } from "@/lib/vpn/networks";
import { nativeView } from "../inform/service";
import { networkPlanSchema } from "../networks";
import type { CurrentState } from "../reconcile";
import { getHostLanIp } from "@/lib/host-address";
import { readStore, type PolicyStore } from "./policy-store";
import { forgetClients, readClients } from "./service";
import { RouterOsError } from "../routeros";
import { EquipmentRefusal, findEquipment, refusalFrom, routerOf } from "../service";
import { applyDesired, applyNetworkPlan, holdingRouter, storedPlan } from "../network-service";

const target = z.object({
    routerId: z.string().uuid(),
    mac: z
        .string()
        .transform((value) => merge.macOf(value) ?? "")
        .refine((value) => value !== "", "badMac")
});

/** `confirmSelf` is the operator's yes to cutting off the very device they are using. */
export const blockSchema = target.extend({ blocked: z.boolean(), confirmSelf: z.boolean().default(false) });
export const limitInputSchema = target.extend({ limit: rules.limitSchema.nullable() });
export const restrictSchema = target.extend({
    restriction: rules.restrictionSchema.nullable(),
    confirmSelf: z.boolean().default(false)
});
export const fixedSchema = target.extend({ fixed: z.boolean() });

export type ChangeOutcome = "unchanged" | "applied";

async function routerOnly(routerId: string) {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    return stored;
}

/** The device in the list, read fresh: an action never works from a screen's old copy. */
async function deviceOf(routerId: string, mac: string, transport?: Transport) {
    const { clients } = await readClients(routerId, { transport, fresh: true });
    const found = clients.find((one) => one.mac === mac);
    if (!found) throw new EquipmentRefusal("missing");
    return found;
}

/**
 * Whatever Polaris or the network stands on is never cut off or slowed from here:
 * the router itself, the machine Polaris runs on, and the access points it manages.
 */
export async function refuseProtected(client: merge.Client, routerAddress: string): Promise<void> {
    const [lan, view] = await Promise.all([getHostLanIp(), nativeView()]);
    const own = view.devices.some((one) => merge.macOf(one.mac) === client.mac);
    if (own || (client.ip !== null && (client.ip === routerAddress || client.ip === lan)))
        throw new EquipmentRefusal("clientProtected");
}

/**
 * The operator's own device is cut off only when they said so. `selfIp` is the
 * address the request came from, worked out on the server; it is never taken from
 * the screen. Unknown (a proxy hid it) reads as "not this device".
 */
export function refuseSelf(client: merge.Client, selfIp: string | null | undefined, confirmed: boolean): void {
    if (!confirmed && selfIp && client.ip === selfIp) throw new EquipmentRefusal("clientSelf");
}

export interface ChangeOptions {
    /** The policies to leave the router matching; the stored ones when absent. */
    readonly store?: PolicyStore;
    /** The policies the router matches now, when they are not the stored ones. */
    readonly previous?: PolicyStore;
}

export async function changeRules(
    routerId: string,
    change: rules.RuleChange | readonly rules.RuleChange[],
    transport?: Transport,
    options: ChangeOptions = {}
): Promise<ChangeOutcome> {
    const stored = await routerOnly(routerId);
    const policies = options.store ?? (await readStore(routerId));
    try {
        return await holdingRouter(routerId, async () => {
            const router = routerOf(stored, transport);
            const names = rules.listsOf(policies, options.previous ?? policies);
            // The router may not have the IPv6 package at all: then there is no IPv6 to cover.
            const raw6 = await router.list(rules.RAW6).catch((error: unknown) => {
                if (error instanceof RouterOsError && error.code === "notFound") return null;
                throw error;
            });
            const [raw, queues, ...entries] = await Promise.all([
                router.list(rules.RAW),
                router.list(rules.QUEUE),
                // Only the lists that are ours: a router may hold a blocklist of thousands.
                ...names.map((list) => router.list(rules.ADDRESS_LIST, undefined, { list })),
                ...(raw6 ? names.map((list) => router.list(rules.ADDRESS_LIST6, undefined, { list })) : [])
            ]);
            const current: CurrentState = new Map([
                [rules.RAW, raw],
                [rules.QUEUE, queues],
                [rules.ADDRESS_LIST, entries.slice(0, names.length).flat()],
                ...(raw6
                    ? ([
                          [rules.RAW6, raw6],
                          [rules.ADDRESS_LIST6, entries.slice(names.length).flat()]
                      ] as [string, typeof raw][])
                    : [])
            ]);
            const desired = rules.desiredRules(current, change, policies, raw6 !== null);
            const raws = desired.owned.filter((one) => one.menu === rules.RAW);
            if (
                raws.filter((one) => one.key.startsWith("client:block:")).length > rules.MAX_BLOCKED ||
                raws.length > rules.MAX_RAW_RULES ||
                desired.owned.filter((one) => one.menu === rules.RAW6).length > rules.MAX_RAW_RULES ||
                desired.owned.filter((one) => one.menu === rules.QUEUE).length > rules.MAX_QUEUES
            )
                throw new EquipmentRefusal("clientTooMany");
            return applyDesired(router, desired, () => routerOf(stored, transport, true));
        });
    } catch (error) {
        throw refusalFrom(error);
    } finally {
        forgetClients(routerId);
    }
}

/** Drops everything the device sends through the router, or lets it through again. */
export async function setBlocked(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = blockSchema.parse(input);
    const stored = await routerOnly(parsed.routerId);
    if (parsed.blocked) {
        const client = await deviceOf(parsed.routerId, parsed.mac, transport);
        await refuseProtected(client, stored.host);
        refuseSelf(client, selfIp, parsed.confirmSelf);
    }
    return changeRules(
        parsed.routerId,
        { kind: "block", mac: parsed.mac, on: parsed.blocked },
        transport
    );
}

/** Caps the device's speed at its current address, or takes the cap off. */
export async function setLimit(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = limitInputSchema.parse(input);
    const stored = await routerOnly(parsed.routerId);
    if (parsed.limit === null)
        return changeRules(parsed.routerId, { kind: "limit", mac: parsed.mac, limit: null }, transport);
    const client = await deviceOf(parsed.routerId, parsed.mac, transport);
    if (!client.ip) throw new EquipmentRefusal("clientNoAddress");
    await refuseProtected(client, stored.host);
    return changeRules(
        parsed.routerId,
        { kind: "limit", mac: parsed.mac, limit: { ...parsed.limit, ip: client.ip } },
        transport
    );
}

/**
 * Keeps a device off the internet or off named places, all the time or in a window
 * of the week, or takes the restriction off. The device stays on the local network
 * unless the restriction is "everything".
 */
export async function setRestriction(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = restrictSchema.parse(input);
    const stored = await routerOnly(parsed.routerId);
    if (parsed.restriction === null)
        return changeRules(parsed.routerId, { kind: "restrict", mac: parsed.mac, restriction: null }, transport);
    const client = await deviceOf(parsed.routerId, parsed.mac, transport);
    await refuseProtected(client, stored.host);
    // Keeping a device off named places cannot cut the operator off from Polaris itself.
    if (parsed.restriction.scope !== "destinations") refuseSelf(client, selfIp, parsed.confirmSelf);
    return changeRules(
        parsed.routerId,
        { kind: "restrict", mac: parsed.mac, restriction: parsed.restriction },
        transport
    );
}

/**
 * Makes the device's current address its own, or gives the address back to the
 * pool. Only a reservation Polaris wrote can be given back; a fixed lease the
 * operator made on the router is theirs.
 */
export async function setFixed(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = fixedSchema.parse(input);
    await routerOnly(parsed.routerId);
    const plan = await storedPlan(parsed.routerId);
    const holder = plan.networks.find((one) => one.reservations.some((r) => r.mac === parsed.mac));
    let networks = plan.networks;
    if (parsed.fixed) {
        if (holder) return "unchanged";
        const client = await deviceOf(parsed.routerId, parsed.mac, transport);
        if (client.fixed) throw new EquipmentRefusal("clientAlreadyFixed");
        const ip = client.ip;
        if (!ip) throw new EquipmentRefusal("clientNoAddress");
        const home = plan.networks.find((one) => one.dhcp && isHostOf(one.cidr, ip));
        if (!home) throw new EquipmentRefusal("clientNoNetwork");
        networks = plan.networks.map((one) =>
            one === home
                ? { ...one, reservations: [...one.reservations, { mac: parsed.mac, address: ip }] }
                : one
        );
    } else {
        if (!holder) return "unchanged";
        networks = plan.networks.map((one) =>
            one === holder
                ? { ...one, reservations: one.reservations.filter((r) => r.mac !== parsed.mac) }
                : one
        );
    }
    // The same checks the networks screen makes: inside the subnet, not the gateway, no twice.
    const next = networkPlanSchema.safeParse({ ...plan, networks });
    if (!next.success)
        throw new EquipmentRefusal("clientRefused", next.error.issues[0]?.message ?? "");
    try {
        await applyNetworkPlan({ routerId: parsed.routerId, plan: next.data }, transport);
    } catch (error) {
        throw refusalFrom(error);
    } finally {
        forgetClients(parsed.routerId);
    }
    return "applied";
}
