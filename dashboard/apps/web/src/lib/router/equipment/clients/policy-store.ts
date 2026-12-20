/**
 * Named policies for the devices on a router, and which device was given which.
 *
 * A policy is a restriction and a speed cap that can be given to any number of
 * devices, the way UniFi's client groups and Firewalla's groups are used: change the
 * policy once and every member follows. On the router a policy is one address list
 * and one small set of rules that match it (`rules.ts`), however many devices belong
 * to it; what is kept here is the names, the membership, and the addresses each member
 * was last written into the list with, which no router can hold.
 *
 * Server-only.
 */

import { z } from "zod";
import { macOf } from "./merge";
import { limitSchema, restrictionSchema } from "./shapes";
import { DEVICE_KINDS, hoursSchema, MAX_DECIDED, MAX_GRANTS } from "../access/shapes";
import { policiesKey } from "../service";
import { getSetting, setSetting } from "@/lib/setting-store";

export const MAX_POLICIES = 1024;
/** Devices in policies, all together. A member is one address-list entry per address. */
export const MAX_MEMBERS = 100_000;
/** Addresses of one member kept in its policy's lists, of each family. */
export const MAX_ADDRESSES = 64;
/** Members with a speed cap in all: each is its own queue on the router. */
export const MAX_POLICY_LIMITED = 20_000;

export const policySchema = z.object({
    id: z.string().uuid(),
    name: z
        .string()
        .trim()
        .min(1, "policyName")
        .max(40, "policyName")
        .regex(/^[^\p{Cc}]*$/u, "policyName"),
    restriction: restrictionSchema.nullable().default(null),
    limit: limitSchema.nullable().default(null)
});
export type Policy = z.infer<typeof policySchema>;

/**
 * A member: its policy, and the addresses written into that policy's lists, as the
 * router knew them: none while the device has none.
 */
export const memberSchema = z.object({
    policy: z.string().uuid(),
    ips: z.array(z.string().max(45)).max(MAX_ADDRESSES).default([]),
    ip6: z.array(z.string().max(45)).max(MAX_ADDRESSES).default([])
});
export type Member = z.infer<typeof memberSchema>;

/**
 * What one network lets in. `approved` and `denied` are the operator's decisions;
 * `members` is what they come to now (who is let in, at which addresses), worked out
 * again at every sync, since a lease moves and a device of a kind arrives or leaves.
 */
export const networkAccessSchema = z.object({
    /** Null: any kind. A list: only these kinds are let in. */
    kinds: z.array(z.enum(DEVICE_KINDS)).nullable().default(null),
    /** New devices wait until they are approved. */
    strict: z.boolean().default(false),
    approved: z.record(z.string(), z.object({ at: z.number() })).default({}),
    denied: z.array(z.string().max(17)).max(MAX_DECIDED).default([]),
    members: z.record(z.string(), z.object({ ips: z.array(z.string().max(45)).max(MAX_ADDRESSES).default([]), ip6: z.array(z.string().max(45)).max(MAX_ADDRESSES).default([]) })).default({}),
    /** Addresses always let in: Polaris's own on this network. */
    extra: z.array(z.string().max(45)).max(16).default([]),
    /** The network's VLAN interface on the router. */
    iface: z.string().max(32).default("")
});
export type NetworkAccess = z.infer<typeof networkAccessSchema>;

/** Timed access for one device: from `start` to `end` on the router's clock, optionally only at set hours. */
export const grantSchema = z.object({
    id: z.string().uuid(),
    mac: z.string().max(17),
    label: z.string().max(64).default(""),
    start: z.string().max(16),
    end: z.string().max(16),
    hours: hoursSchema.nullable().default(null),
    /** Where it came from: by hand, or a source such as a booking or an access code. */
    source: z.string().max(32).default("manual")
});
export type Grant = z.infer<typeof grantSchema>;

export const accessSchema = z.object({
    networks: z.record(z.string(), networkAccessSchema).default({}),
    grants: z.array(grantSchema).max(MAX_GRANTS).default([])
});
export type AccessStore = z.infer<typeof accessSchema>;
export const NO_ACCESS: AccessStore = { networks: {}, grants: [] };

const storeSchema = z.object({
    policies: z.array(policySchema).max(MAX_POLICIES).default([]),
    members: z.record(z.string(), memberSchema).default({}),
    access: accessSchema.optional()
});
export type PolicyStore = z.infer<typeof storeSchema>;

export const EMPTY: PolicyStore = { policies: [], members: {} };

export async function readStore(routerId: string): Promise<PolicyStore> {
    const raw = await getSetting(policiesKey(routerId));
    if (!raw) return EMPTY;
    try {
        const parsed = storeSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : EMPTY;
    } catch {
        return EMPTY;
    }
}

const writing = new Map<string, Promise<unknown>>();

/**
 * One change to a router's rules at a time, each handed the policies the one before it
 * left: whatever writes rules derived from the policies goes through here, or it could
 * write them from policies that have just been replaced.
 */
export function withStore<T>(
    routerId: string,
    run: (store: PolicyStore) => Promise<T>
): Promise<T> {
    const start = async () => run(await readStore(routerId));
    const before = writing.get(routerId) ?? Promise.resolve();
    const next = before.then(start, start);
    writing.set(
        routerId,
        next.catch(() => undefined)
    );
    return next;
}

/**
 * A change to the policies themselves, in turn with everything else (`withStore`).
 * `change` may do work on the router first and returns the store to keep only
 * once that work held: a failure leaves the stored policies as they were.
 */
export function changeStore<T>(
    routerId: string,
    change: (
        store: PolicyStore
    ) => Promise<{ store: PolicyStore; result: T }> | { store: PolicyStore; result: T }
): Promise<T> {
    return withStore(routerId, async (store) => {
        const made = await change(store);
        await setSetting(policiesKey(routerId), JSON.stringify(made.store));
        return made.result;
    });
}

/** Whatever the store holds about who a network lets in and timed access. */
export function accessOf(store: PolicyStore): AccessStore {
    return store.access ?? NO_ACCESS;
}

/** Whether the store has any rule that needs the router kept in step with the clients. */
export function hasAccess(store: PolicyStore): boolean {
    const access = accessOf(store);
    return access.grants.length > 0 || Object.values(access.networks).some((one) => one.strict || one.kinds !== null);
}

/** The members of one policy, by MAC. */
export function membersOf(store: PolicyStore, policyId: string): string[] {
    return Object.entries(store.members)
        .filter(([, member]) => member.policy === policyId)
        .map(([mac]) => mac);
}

/** MAC -> the policy it was given, for the device list. */
export function policyOfMembers(store: PolicyStore): Record<string, { id: string; name: string }> {
    const named = new Map(store.policies.map((one) => [one.id, one]));
    const out: Record<string, { id: string; name: string }> = {};
    for (const [mac, member] of Object.entries(store.members)) {
        const found = named.get(member.policy);
        const normal = macOf(mac);
        if (found && normal) out[normal] = { id: found.id, name: found.name };
    }
    return out;
}

export async function memberPolicies(routerId: string) {
    return policyOfMembers(await readStore(routerId));
}
