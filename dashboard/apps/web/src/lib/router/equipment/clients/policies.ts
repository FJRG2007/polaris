/**
 * Giving devices a named policy: a restriction and a speed cap set once, followed
 * by every member.
 *
 * On the router a policy is one address list plus a handful of rules that match it
 * (`rules.ts`), however many devices belong to it, so a restriction scales to
 * thousands of members; only a speed cap needs a queue per member, and that is the
 * one ceiling (`MAX_QUEUES`), shown before saving. A device's own restriction is
 * never touched by its policy: both apply and the stricter wins, and a device's own
 * cap replaces its policy's.
 *
 * The router is written first and the stored policies are committed only once that
 * held, so a failed write never leaves a device named as belonging to rules it has
 * not got. Addresses change under DHCP, so every write re-reads each member's
 * addresses, and `syncAddresses` repairs the list when one moves in between.
 *
 * Server-only.
 */

import { z } from "zod";
import * as rules from "./rules";
import * as store from "./policy-store";
import { isIPv4 } from "node:net";
import { macOf } from "./merge";
import { deriveMembers } from "../access/records";
import { accessContext, NO_CONTEXT, type AccessContext } from "../access/context";
import type { Transport } from "../transport";
import { forgetClients, readClients, type Held } from "./service";
import { EquipmentRefusal, findRouter, listEquipment } from "../service";
import {
    changeRules,
    clearEndedTimeouts,
    refuseProtected,
    refuseSelf,
    type ChangeOutcome
} from "./apply";

const router = z.string().uuid();

export const savePolicySchema = z.object({
    routerId: router,
    // Absent: a new policy.
    id: z.string().uuid().optional(),
    name: store.policySchema.shape.name,
    restriction: rules.restrictionSchema.nullable(),
    limit: rules.limitSchema.nullable(),
    confirmSelf: z.boolean().default(false)
});

export const deletePolicySchema = z.object({ routerId: router, id: z.string().uuid() });

export const assignSchema = z.object({
    routerId: router,
    mac: z
        .string()
        .transform((value) => macOf(value) ?? "")
        .refine((value) => value !== "", "badMac"),
    // Null takes the device out of its policy.
    policyId: z.string().uuid().nullable(),
    confirmSelf: z.boolean().default(false)
});

type Addresses = Pick<Held, "clients" | "addressed">;

/**
 * What a member's list entries become. A read that lacked a source says nothing about
 * the addresses it did not find, so those stay: dropping one would lift the policy.
 */
function addressesNow(
    found: readonly string[],
    before: readonly string[],
    whole: boolean
): string[] {
    const all = whole ? found : [...new Set([...found, ...before])];
    return all.slice(0, store.MAX_ADDRESSES).sort();
}

/**
 * Who each network lets in, from the operator's decisions and the devices read now.
 * An addressless read keeps what it did not find: a device it missed is not let out.
 */
function withAccess(
    current: store.PolicyStore,
    read: Addresses,
    context: AccessContext
): store.AccessStore | undefined {
    if (!current.access) return undefined;
    const granted = new Set(current.access.grants.map((one) => one.mac));
    const networks = Object.fromEntries(
        Object.entries(current.access.networks).map(([id, rule]) => {
            const fact = context.facts[id];
            const members: store.NetworkAccess["members"] = {};
            for (const [mac, found] of Object.entries(
                deriveMembers(id, rule, read.clients, context.exempt, granted)
            ))
                members[mac] = {
                    ips: addressesNow(
                        found.ips.filter(isIPv4),
                        rule.members[mac]?.ips ?? [],
                        read.addressed
                    ),
                    ip6: addressesNow(found.ip6, rule.members[mac]?.ip6 ?? [], read.addressed)
                };
            if (!read.addressed)
                for (const [mac, before] of Object.entries(rule.members))
                    if (!(mac in members) && !read.clients.some((one) => one.mac === mac))
                        members[mac] = before;
            return [
                id,
                {
                    ...rule,
                    members,
                    iface: fact?.iface ?? rule.iface,
                    extra: fact?.extra ?? rule.extra
                }
            ];
        })
    );
    return { ...current.access, networks };
}

/** Each member's addresses as the router knows them now; none when the device has none. */
function withAddresses(
    current: store.PolicyStore,
    read: Addresses,
    context: AccessContext = NO_CONTEXT
): store.PolicyStore {
    const byMac = new Map(read.clients.map((one) => [one.mac, one]));
    const access = withAccess(current, read, context);
    return {
        ...current,
        ...(access ? { access } : {}),
        members: Object.fromEntries(
            Object.entries(current.members).map(([mac, member]) => {
                const seen = byMac.get(mac);
                const ips = (seen?.ips ?? []).filter(isIPv4);
                return [
                    mac,
                    {
                        ...member,
                        ips: addressesNow(ips, member.ips, read.addressed),
                        ip6: addressesNow(seen?.ip6 ?? [], member.ip6, read.addressed)
                    }
                ];
            })
        )
    };
}

/**
 * Devices a policy caps: one queue each while they are connected. The ones away count
 * too, since each needs its queue back when it returns.
 */
function queuesOf(next: store.PolicyStore): number {
    const limited = new Set(next.policies.filter((one) => one.limit).map((one) => one.id));
    return Object.values(next.members).filter((one) => limited.has(one.policy)).length;
}

/** Refuses a change that goes past a ceiling; one that does not add to it is always let through. */
function refuseCeiling(next: store.PolicyStore, current: store.PolicyStore): void {
    const over = (count: (one: store.PolicyStore) => number, most: number) =>
        count(next) > most && count(next) > count(current);
    if (over((one) => Object.keys(one.members).length, store.MAX_MEMBERS))
        throw new EquipmentRefusal("policyTooMany");
    if (over(queuesOf, store.MAX_POLICY_LIMITED)) throw new EquipmentRefusal("clientTooMany");
    const admitted = (one: store.PolicyStore) =>
        Object.values(store.accessOf(one).networks).reduce(
            (sum, rule) => sum + Object.keys(rule.members).length,
            0
        );
    if (over(admitted, store.MAX_MEMBERS)) throw new EquipmentRefusal("policyTooMany");
}

export interface PolicyView extends store.Policy {
    readonly members: number;
}

export interface PolicyList {
    readonly policies: PolicyView[];
    /** Members that may have a speed cap, and the most there can be. */
    readonly capped: number;
    readonly cappedMax: number;
}

export async function listPolicies(routerId: string): Promise<PolicyList> {
    const current = await store.readStore(routerId);
    const counts = new Map<string, number>();
    for (const member of Object.values(current.members))
        counts.set(member.policy, (counts.get(member.policy) ?? 0) + 1);
    return {
        policies: current.policies.map((one) => ({ ...one, members: counts.get(one.id) ?? 0 })),
        capped: queuesOf(current),
        cappedMax: store.MAX_POLICY_LIMITED
    };
}

/**
 * Routers whose last change ended well in this process. A large change is made in steps,
 * so one that failed, or that a restart cut short, can leave the router between the two:
 * a router not in here is brought back to the stored policies by the next sync.
 */
const settled = new Set<string>();

/** Writes `next` to the router and, once that held, keeps it as the stored policies. */
export async function commit(
    routerId: string,
    read: Addresses,
    transport: Transport | undefined,
    build: (current: store.PolicyStore) => store.PolicyStore,
    syncing = false
): Promise<ChangeOutcome> {
    const context = await accessContext(routerId).catch(() => NO_CONTEXT);
    try {
        const outcome = await store.changeStore(routerId, async (current) => {
            const next = withAddresses(build(current), read, context);
            refuseCeiling(next, current);
            const result = await changeRules(routerId, [], transport, {
                store: next,
                previous: current,
                syncing
            });
            return { store: next, result };
        });
        settled.add(routerId);
        return outcome;
    } catch (error) {
        settled.delete(routerId);
        throw error;
    }
}

/** Creates or changes a policy; every member's rules follow it. */
export async function savePolicy(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = savePolicySchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    const id = parsed.id ?? crypto.randomUUID();
    const policy: store.Policy = {
        id,
        name: parsed.name,
        restriction: parsed.restriction,
        limit: parsed.limit
    };
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    // The same guards as giving one device the policy, for every device it already has.
    const held = await store.readStore(parsed.routerId);
    if (policy.restriction)
        for (const mac of store.membersOf(held, id)) {
            const client = read.clients.find((one) => one.mac === mac);
            if (!client) continue;
            await refuseProtected(client, stored.host);
            if (policy.restriction.scope !== "destinations")
                refuseSelf(client, selfIp, parsed.confirmSelf);
        }
    try {
        const outcome = await commit(parsed.routerId, read, transport, (current) => {
            const exists = current.policies.some((one) => one.id === id);
            if (parsed.id && !exists) throw new EquipmentRefusal("policyMissing");
            if (!exists && current.policies.length >= store.MAX_POLICIES)
                throw new EquipmentRefusal("policyTooMany");
            const taken = current.policies.some(
                (one) => one.id !== id && one.name.toLowerCase() === policy.name.toLowerCase()
            );
            if (taken) throw new EquipmentRefusal("policyName");
            return {
                ...current,
                policies: exists
                    ? current.policies.map((one) => (one.id === id ? policy : one))
                    : [...current.policies, policy]
            };
        });
        return outcome;
    } finally {
        forgetClients(parsed.routerId);
    }
}

/** Removes a policy; its members lose its restriction and cap. */
export async function deletePolicy(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = deletePolicySchema.parse(input);
    await findRouter(parsed.routerId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    try {
        return await commit(parsed.routerId, read, transport, (current) => ({
            policies: current.policies.filter((one) => one.id !== parsed.id),
            members: Object.fromEntries(
                Object.entries(current.members).filter(([, member]) => member.policy !== parsed.id)
            )
        }));
    } finally {
        forgetClients(parsed.routerId);
    }
}

/** Puts a device in a policy, or out of its one. Its own restriction and cap stay as they were. */
export async function assignPolicy(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = assignSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    const read = await readClients(parsed.routerId, { transport, fresh: true });
    const client = read.clients.find((one) => one.mac === parsed.mac);
    if (!client) throw new EquipmentRefusal("missing");
    const held = await store.readStore(parsed.routerId);
    const policy = parsed.policyId
        ? (held.policies.find((one) => one.id === parsed.policyId) ?? null)
        : null;
    if (parsed.policyId && !policy) throw new EquipmentRefusal("policyMissing");
    if (policy?.limit && !client.ip) throw new EquipmentRefusal("clientNoAddress");
    if (policy) {
        await refuseProtected(client, stored.host);
        if (policy.restriction && policy.restriction.scope !== "destinations")
            refuseSelf(client, selfIp, parsed.confirmSelf);
    }
    try {
        return await commit(parsed.routerId, read, transport, (current) => {
            if (policy && !current.policies.some((one) => one.id === policy.id))
                throw new EquipmentRefusal("policyMissing");
            const members = { ...current.members };
            if (policy)
                members[parsed.mac] = {
                    ...(members[parsed.mac] ?? { ips: [], ip6: [] }),
                    policy: policy.id
                };
            else delete members[parsed.mac];
            return { ...current, members };
        });
    } finally {
        forgetClients(parsed.routerId);
    }
}

const lastSync = new Map<string, number>();
const SYNC_EVERY_MS = 60_000;

/**
 * Keeps each member's addresses on the router current. A lease that moved, or an
 * IPv6 address a device started using, is what makes a policy miss it; this is a
 * no-op while every address still matches what was last written. Called by the scheduler
 * for every router with policies, and by a read that sees a device move. It works from
 * the read it is handed and never from an old one, which would put old addresses back.
 */
export async function syncAddresses(
    routerId: string,
    read: Pick<Held, "at" | "clients" | "addressed">,
    transport?: Transport,
    now = Date.now(),
    every = SYNC_EVERY_MS
): Promise<boolean> {
    if (now - read.at > SYNC_EVERY_MS || now - (lastSync.get(routerId) ?? 0) < every) return false;
    const held = await store.readStore(routerId);
    if (Object.keys(held.members).length === 0 && !store.hasAccess(held)) return false;
    const context = await accessContext(routerId).catch(() => NO_CONTEXT);
    const next = withAddresses(held, read, context);
    const moved = Object.entries(held.members).some(([mac, before]) => {
        const after = next.members[mac]!;
        return before.ips.join() !== after.ips.join() || before.ip6.join() !== after.ip6.join();
    });
    // Timed access is also written again every pass: its state is measured on the router's clock.
    const changed =
        JSON.stringify(store.accessOf(next)) !== JSON.stringify(store.accessOf(held)) ||
        store.accessOf(held).grants.length > 0;
    if (!moved && !changed && settled.has(routerId)) return false;
    lastSync.set(routerId, now);
    return (await commit(routerId, read, transport, (current) => current, true)) === "applied";
}

/**
 * The scheduler's pass: every router once. Devices in a policy have their addresses
 * brought up to date, and a time-out that ended while the router was off is taken
 * away. A router that does not answer is skipped, and tried again at the next pass.
 */
export async function syncAllPolicies(
    transport?: Transport
): Promise<{ synced: number; skipped: number }> {
    let synced = 0;
    let skipped = 0;
    for (const one of await listEquipment()) {
        if (one.kind !== "routeros") continue;
        try {
            const ended = await clearEndedTimeouts(one.id, transport);
            const held = await store.readStore(one.id);
            const follows = Object.keys(held.members).length > 0 || store.hasAccess(held);
            const moved =
                follows &&
                (await syncAddresses(
                    one.id,
                    await readClients(one.id, { transport, fresh: true }),
                    transport,
                    Date.now(),
                    0
                ));
            if (ended || moved) synced += 1;
        } catch {
            skipped += 1;
        }
    }
    return { synced, skipped };
}
