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
 * address, and `syncAddresses` repairs the list when one moves in between.
 *
 * Server-only.
 */

import { z } from "zod";
import * as rules from "./rules";
import * as store from "./policy-store";
import { macOf, type Client } from "./merge";
import type { Transport } from "../transport";
import { forgetClients, readClients } from "./service";
import { RouterOsError } from "../routeros";
import { EquipmentRefusal, findEquipment, listEquipment, routerOf } from "../service";
import { changeRules, refuseProtected, refuseSelf, type ChangeOutcome } from "./apply";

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

async function routerOnly(routerId: string) {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    return stored;
}

/** Each device's IPv6 neighbors by MAC; null when the router has no IPv6 at all. */
export type Neighbors = Readonly<Record<string, readonly string[]>> | null;

const GLOBAL_V6 = /^(?!fe80:|ff)[0-9a-f]*:[0-9a-f:]+$/i;

/**
 * What the router has learned of each device's IPv6 addresses. A device may hold
 * several, and rotates the temporary ones, which is why a policy's list is rebuilt
 * from this on every change and every sync. Link-local and multicast are left out:
 * they never reach the internet.
 */
export async function neighborsOf(routerId: string, transport?: Transport): Promise<Neighbors> {
    const stored = await routerOnly(routerId);
    let rows;
    try {
        rows = await routerOf(stored, transport).list("/ipv6/neighbor", ["address", "mac-address", "status"]);
    } catch (error) {
        if (error instanceof RouterOsError && error.code === "notFound") return null;
        throw error;
    }
    const found: Record<string, Set<string>> = {};
    for (const row of rows) {
        const mac = macOf(row["mac-address"] ?? "");
        const address = (row.address ?? "").toLowerCase();
        if (!mac || row.status === "failed" || !GLOBAL_V6.test(address)) continue;
        (found[mac] ??= new Set()).add(address);
    }
    return Object.fromEntries(Object.entries(found).map(([mac, set]) => [mac, [...set].sort().slice(0, 16)]));
}

/** Each member's addresses as the router knows them now; none when the device has none. */
function withAddresses(
    current: store.PolicyStore,
    clients: readonly Pick<Client, "mac" | "ip">[],
    neighbors: Neighbors
): store.PolicyStore {
    const byMac = new Map(clients.map((one) => [one.mac, one.ip]));
    return {
        ...current,
        members: Object.fromEntries(
            Object.entries(current.members).map(([mac, member]) => [
                mac,
                { ...member, ip: byMac.get(mac) ?? null, ip6: [...(neighbors?.[mac] ?? [])] }
            ])
        )
    };
}

/** Devices that are capped by a policy and have no cap of their own: one queue each. */
function queuesOf(next: store.PolicyStore): number {
    const limited = new Set(next.policies.filter((one) => one.limit).map((one) => one.id));
    return Object.values(next.members).filter((one) => limited.has(one.policy) && one.ip).length;
}

function refuseCeiling(next: store.PolicyStore): void {
    if (Object.keys(next.members).length > store.MAX_MEMBERS) throw new EquipmentRefusal("policyTooMany");
    if (queuesOf(next) > store.MAX_POLICY_LIMITED) throw new EquipmentRefusal("clientTooMany");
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

/** Writes `next` to the router and, once that held, keeps it as the stored policies. */
async function commit(
    routerId: string,
    clients: readonly Pick<Client, "mac" | "ip">[],
    transport: Transport | undefined,
    build: (current: store.PolicyStore) => store.PolicyStore
): Promise<ChangeOutcome> {
    const neighbors = await neighborsOf(routerId, transport);
    return store.changeStore(routerId, async (current) => {
        const next = withAddresses(build(current), clients, neighbors);
        refuseCeiling(next);
        const outcome = await changeRules(routerId, [], transport, { store: next, previous: current });
        return { store: next, result: outcome };
    });
}

/** Creates or changes a policy; every member's rules follow it. */
export async function savePolicy(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<ChangeOutcome> {
    const parsed = savePolicySchema.parse(input);
    const stored = await routerOnly(parsed.routerId);
    const id = parsed.id ?? crypto.randomUUID();
    const policy: store.Policy = {
        id,
        name: parsed.name,
        restriction: parsed.restriction,
        limit: parsed.limit
    };
    const { clients } = await readClients(parsed.routerId, { transport, fresh: true });
    // The same guards as giving one device the policy, for every device it already has.
    const held = await store.readStore(parsed.routerId);
    if (policy.restriction)
        for (const mac of store.membersOf(held, id)) {
            const client = clients.find((one) => one.mac === mac);
            if (!client) continue;
            await refuseProtected(client, stored.host);
            if (policy.restriction.scope !== "destinations") refuseSelf(client, selfIp, parsed.confirmSelf);
        }
    try {
        const outcome = await commit(parsed.routerId, clients, transport, (current) => {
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
    await routerOnly(parsed.routerId);
    const { clients } = await readClients(parsed.routerId, { transport, fresh: true });
    try {
        return await commit(parsed.routerId, clients, transport, (current) => ({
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
    const stored = await routerOnly(parsed.routerId);
    const { clients } = await readClients(parsed.routerId, { transport, fresh: true });
    const client = clients.find((one) => one.mac === parsed.mac);
    if (!client) throw new EquipmentRefusal("missing");
    const held = await store.readStore(parsed.routerId);
    const policy = parsed.policyId ? (held.policies.find((one) => one.id === parsed.policyId) ?? null) : null;
    if (parsed.policyId && !policy) throw new EquipmentRefusal("policyMissing");
    if (policy?.limit && !client.ip) throw new EquipmentRefusal("clientNoAddress");
    if (policy) {
        await refuseProtected(client, stored.host);
        if (policy.restriction && policy.restriction.scope !== "destinations")
            refuseSelf(client, selfIp, parsed.confirmSelf);
    }
    try {
        return await commit(parsed.routerId, clients, transport, (current) => {
            const members = { ...current.members };
            if (policy) members[parsed.mac] = { policy: policy.id, ip: client.ip, ip6: [] };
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
 * no-op while every address still matches. Called by the scheduler for every router
 * with policies, and by a read that sees a device move.
 */
export async function syncAddresses(
    routerId: string,
    clients: readonly Pick<Client, "mac" | "ip">[],
    transport?: Transport,
    now = Date.now(),
    every = SYNC_EVERY_MS
): Promise<boolean> {
    const held = await store.readStore(routerId);
    if (Object.keys(held.members).length === 0) return false;
    const neighbors = await neighborsOf(routerId, transport);
    const next = withAddresses(held, clients, neighbors);
    const moved = Object.keys(held.members).some((mac) => {
        const before = held.members[mac]!;
        const after = next.members[mac]!;
        return before.ip !== after.ip || before.ip6.join() !== after.ip6.join();
    });
    if (!moved || now - (lastSync.get(routerId) ?? 0) < every) return false;
    lastSync.set(routerId, now);
    await commit(routerId, clients, transport, (current) => current);
    return true;
}

/**
 * The scheduler's pass: every router that has devices in a policy, once. A router
 * that does not answer is skipped, and tried again at the next pass.
 */
export async function syncAllPolicies(transport?: Transport): Promise<{ synced: number; skipped: number }> {
    let synced = 0;
    let skipped = 0;
    for (const one of await listEquipment()) {
        if (one.kind !== "routeros") continue;
        try {
            if (Object.keys((await store.readStore(one.id)).members).length === 0) continue;
            const { clients } = await readClients(one.id, { transport, fresh: true });
            if (await syncAddresses(one.id, clients, transport, Date.now(), 0)) synced += 1;
        } catch {
            skipped += 1;
        }
    }
    return { synced, skipped };
}
