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
import { timeoutsIn } from "./timeouts";
import { timeoutSchema } from "./shapes";
import { dropFromWifi, isControllerRefusal, refuseOnWifi } from "./wifi-access";
import type { Transport } from "../transport";
import { isHostOf } from "@/lib/vpn/networks";
import { nativeView } from "../inform/service";
import { networkPlanSchema } from "../networks";
import { ownedKey, type CurrentState, type DesiredState } from "../reconcile";
import { getHostLanIp } from "@/lib/host-address";
import { accessOf, withStore, type PolicyStore } from "./policy-store";
import { SCHEDULER, clockStamp } from "../access/records";
import { forgetClients, readClients } from "./service";
import { RouterOsError, type RosRecord, type RouterOs } from "../routeros";
import { EquipmentRefusal, findRouter, refusalFrom, routerOf } from "../service";
import { applyDesired, applyNetworkPlan, holdingRouter, storedPlan } from "../network-service";

const target = z.object({
    routerId: z.string().uuid(),
    mac: z
        .string()
        .transform((value) => merge.macOf(value) ?? "")
        .refine((value) => value !== "", "badMac")
});

/** `confirmSelf` is the operator's yes to cutting off the very device they are using. */
export const blockSchema = target.extend({
    blocked: z.boolean(),
    confirmSelf: z.boolean().default(false)
});
export const kickSchema = target.extend({ confirmSelf: z.boolean().default(false) });
export const timeoutInputSchema = target.extend({
    /** Null lets the device back in now. */
    minutes: timeoutSchema.nullable(),
    confirmSelf: z.boolean().default(false)
});
export const limitInputSchema = target.extend({ limit: rules.limitSchema.nullable() });
export const restrictSchema = target.extend({
    restriction: rules.restrictionSchema.nullable(),
    confirmSelf: z.boolean().default(false)
});
/** `allowFiltering` is the operator's yes to the bridge filtering by port again. */
export const fixedSchema = target.extend({
    fixed: z.boolean(),
    allowFiltering: z.boolean().default(false)
});

export type ChangeOutcome = "unchanged" | "applied";

/** `wifiMissed`: done on the router, but a Wi-Fi controller did not take its part. */
export type BlockOutcome = ChangeOutcome | "wifiMissed";

const LISTS_AT_ONCE = 8;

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
    if (own || merge.holdsAddress(client, routerAddress) || merge.holdsAddress(client, lan))
        throw new EquipmentRefusal("clientProtected");
}

/**
 * The operator's own device is cut off only when they said so. `selfIp` is the
 * address the request came from, worked out on the server; it is never taken from
 * the screen. Unknown (a proxy hid it) reads as "not this device".
 */
export function refuseSelf(
    client: merge.Client,
    selfIp: string | null | undefined,
    confirmed: boolean
): void {
    if (!confirmed && merge.holdsAddress(client, selfIp)) throw new EquipmentRefusal("clientSelf");
}

export interface ChangeOptions {
    /** The policies to leave the router matching, from inside `withStore`; the stored ones when absent. */
    readonly store?: PolicyStore;
    /** The policies the router matches now, when they are not the stored ones. */
    readonly previous?: PolicyStore;
    /** Only bringing the router up to date: never refused for how much there already is. */
    readonly syncing?: boolean;
}

/** The entries of the lists named, a few requests at a time: a router takes only so many at once. */
async function entriesOf(
    router: RouterOs,
    menu: string,
    names: readonly string[]
): Promise<RosRecord[]> {
    const found: RosRecord[] = [];
    for (let from = 0; from < names.length; from += LISTS_AT_ONCE)
        found.push(
            ...(
                await Promise.all(
                    names
                        .slice(from, from + LISTS_AT_ONCE)
                        .map((list) => router.list(menu, undefined, { list }))
                )
            ).flat()
        );
    return found;
}

/** What the router holds of ours, read from our own lists only: it may hold a blocklist of thousands. */
async function readOwn(
    router: RouterOs,
    lists: readonly string[]
): Promise<Map<string, RosRecord[]>> {
    const [raw, queues, schedulers, raw6] = await Promise.all([
        router.list(rules.RAW),
        router.list(rules.QUEUE),
        router.list(SCHEDULER),
        // The router may not have the IPv6 package at all: then there is no IPv6 to cover.
        router.list(rules.RAW6).catch((error: unknown) => {
            if (error instanceof RouterOsError && error.code === "notFound") return null;
            throw error;
        })
    ]);
    const current = new Map([
        [rules.RAW, raw],
        [rules.QUEUE, queues],
        [SCHEDULER, schedulers],
        [
            rules.ADDRESS_LIST,
            await entriesOf(router, rules.ADDRESS_LIST, [rules.PRIVATE_LIST, ...lists])
        ]
    ]);
    if (raw6)
        current
            .set(rules.RAW6, raw6)
            .set(
                rules.ADDRESS_LIST6,
                await entriesOf(router, rules.ADDRESS_LIST6, [rules.PRIVATE_LIST6, ...lists])
            );
    return current;
}

/** Whether `desired` takes the router past a ceiling it was not already past. */
function exceeds(desired: DesiredState, current: CurrentState): boolean {
    const over = (menu: string, prefix: string, most: number) => {
        const wanted = desired.owned.filter(
            (one) => one.menu === menu && one.key.startsWith(prefix)
        );
        const held = (current.get(menu) ?? []).filter((one) => ownedKey(one)?.startsWith(prefix));
        return wanted.length > most && wanted.length > held.length;
    };
    return (
        over(rules.RAW, "client:block:", rules.MAX_BLOCKED) ||
        over(rules.RAW, "client:", rules.MAX_RAW_RULES) ||
        over(rules.RAW6, "client:", rules.MAX_RAW_RULES) ||
        over(rules.QUEUE, "client:", rules.MAX_QUEUES)
    );
}

export async function changeRules(
    routerId: string,
    change: rules.RuleChange | readonly rules.RuleChange[],
    transport?: Transport,
    options: ChangeOptions = {}
): Promise<ChangeOutcome> {
    const stored = await findRouter(routerId);
    const write = (policies: PolicyStore) =>
        holdingRouter(routerId, async () => {
            const router = routerOf(stored, transport);
            const current = await readOwn(
                router,
                rules.listsOf(policies, options.previous ?? policies)
            );
            // What ends at a time is measured on the router's own clock; only read when there is some.
            const asked = ("kind" in change ? [change] : change).some(
                (one) => one.kind === "timeout" && one.minutes !== null
            );
            const timed =
                asked ||
                accessOf(policies).grants.length > 0 ||
                timeoutsIn(current.get(rules.RAW) ?? []).length > 0;
            const now = timed
                ? clockStamp(await router.one("/system/clock").catch(() => null))
                : null;
            // Without a clock it could never be let back in by itself.
            if (asked && now === null) throw new EquipmentRefusal("clientNoClock");
            const desired = rules.desiredRules(
                current,
                change,
                policies,
                current.has(rules.RAW6),
                now
            );
            if (!options.syncing && exceeds(desired, current))
                throw new EquipmentRefusal("clientTooMany");
            return applyDesired(router, desired, () => routerOf(stored, transport, true), current);
        });
    try {
        return await (options.store ? write(options.store) : withStore(routerId, write));
    } catch (error) {
        throw refusalFrom(error);
    } finally {
        forgetClients(routerId);
    }
}

/**
 * Drops everything the device sends through the router and keeps it off the Wi-Fi of
 * every controller, or lets it through and join again. The router's rule is what a
 * block stands on: a controller that fails never stops one, and the outcome says so.
 * Taking it off asks the controllers first, and one that does not answer leaves the
 * device blocked, to finish by trying again. One that says no would say it every time,
 * so the router's rule still goes and the outcome says the Wi-Fi did not follow.
 */
export async function setBlocked(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<BlockOutcome> {
    const parsed = blockSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    let wifiMissed = false;
    if (parsed.blocked) {
        const client = await deviceOf(parsed.routerId, parsed.mac, transport);
        await refuseProtected(client, stored.host);
        refuseSelf(client, selfIp, parsed.confirmSelf);
    } else {
        try {
            await refuseOnWifi(parsed.mac, false, transport);
        } catch (error) {
            if (!isControllerRefusal(error)) {
                // Anything that is not a device failing is thrown as it is.
                refusalFrom(error);
                console.error("polaris: a controller could not be asked to lift a ban:", error);
                throw new EquipmentRefusal("clientWifiDown");
            }
            wifiMissed = true;
        }
    }
    const outcome = await changeRules(
        parsed.routerId,
        { kind: "block", mac: parsed.mac, on: parsed.blocked },
        transport
    );
    if (parsed.blocked)
        await refuseOnWifi(parsed.mac, true, transport).catch((error: unknown) => {
            console.error("polaris: a blocked device could not be kept off the Wi-Fi:", error);
            wifiMissed = true;
        });
    return wifiMissed ? "wifiMissed" : outcome;
}

/** Sends the device away for so many minutes, or lets it back in before its time. */
export async function setTimedOut(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = timeoutInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    if (parsed.minutes !== null) {
        const client = await deviceOf(parsed.routerId, parsed.mac, transport);
        if (client.blocked) throw new EquipmentRefusal("clientAlreadyOut");
        await refuseProtected(client, stored.host);
        refuseSelf(client, selfIp, parsed.confirmSelf);
    }
    return changeRules(
        parsed.routerId,
        { kind: "timeout", mac: parsed.mac, minutes: parsed.minutes },
        transport
    );
}

/** `wifi`: dropped from the Wi-Fi, back when it rejoins. `minute`: cut off for one minute. */
export type KickOutcome = "wifi" | "minute";

/**
 * Disconnects the device once; it can come back. On a controller's Wi-Fi it is dropped
 * from the air. Anything else (a cable, an access point under no controller) has no
 * connection to drop from here, so it is sent away for the shortest time there is.
 */
export async function kickClient(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<KickOutcome> {
    const parsed = kickSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    const client = await deviceOf(parsed.routerId, parsed.mac, transport);
    // Its minute would replace the time it was sent away for.
    if (client.blocked || client.timeoutUntil) throw new EquipmentRefusal("clientAlreadyOut");
    await refuseProtected(client, stored.host);
    refuseSelf(client, selfIp, parsed.confirmSelf);
    if (await dropFromWifi(parsed.mac, transport)) {
        forgetClients(parsed.routerId);
        return "wifi";
    }
    await changeRules(parsed.routerId, { kind: "timeout", mac: parsed.mac, minutes: 1 }, transport);
    return "minute";
}

/**
 * Takes away the time-outs whose end the router missed because it was off then.
 * Returns whether there were any. A router with none costs one short read.
 */
export async function clearEndedTimeouts(
    routerId: string,
    transport?: Transport
): Promise<boolean> {
    const router = routerOf(await findRouter(routerId), transport);
    const timeouts = timeoutsIn(await router.list(rules.RAW, ["comment", "disabled"]));
    if (timeouts.length === 0) return false;
    const now = clockStamp(await router.one("/system/clock"));
    if (now === null || timeouts.every((one) => one.end > now)) return false;
    return (await changeRules(routerId, [], transport, { syncing: true })) === "applied";
}

/** Caps the device's speed at its current address, or takes the cap off. */
export async function setLimit(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = limitInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    if (parsed.limit === null)
        return changeRules(
            parsed.routerId,
            { kind: "limit", mac: parsed.mac, limit: null },
            transport
        );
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
    const stored = await findRouter(parsed.routerId);
    if (parsed.restriction === null)
        return changeRules(
            parsed.routerId,
            { kind: "restrict", mac: parsed.mac, restriction: null },
            transport
        );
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
    await findRouter(parsed.routerId);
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
        await applyNetworkPlan(
            {
                routerId: parsed.routerId,
                plan: next.data,
                allowFiltering: parsed.allowFiltering
            },
            transport
        );
    } catch (error) {
        throw refusalFrom(error);
    } finally {
        forgetClients(parsed.routerId);
    }
    return "applied";
}
