/**
 * Named policies for the devices on a router, and which device was given which.
 *
 * A policy is a restriction and a speed cap that can be given to any number of
 * devices, the way UniFi's client groups and Firewalla's groups are used: change the
 * policy once and every member follows. On the router a policy is one address list
 * and one small set of rules that match it (`rules.ts`), however many devices belong
 * to it; what is kept here is the names, the membership, and the address each member
 * was last written into the list with, which no router can hold.
 *
 * Server-only.
 */

import { z } from "zod";
import { macOf } from "./merge";
import { limitSchema, restrictionSchema } from "./shapes";
import { policiesKey } from "../service";
import { getSetting, setSetting } from "@/lib/setting-store";

export const MAX_POLICIES = 32;
/** Devices in policies, all together. A member is one address-list entry. */
export const MAX_MEMBERS = 20_000;
/** Members with a speed cap in all: each is its own queue on the router. */
export const MAX_POLICY_LIMITED = 96;

export const policySchema = z.object({
    id: z.string().uuid(),
    name: z.string().trim().min(1, "policyName").max(40, "policyName").regex(/^[^\p{Cc}]*$/u, "policyName"),
    restriction: restrictionSchema.nullable().default(null),
    limit: limitSchema.nullable().default(null)
});
export type Policy = z.infer<typeof policySchema>;

/**
 * A member: its policy, and the addresses written into that policy's lists: the IPv4
 * one (null: none yet) and the IPv6 neighbors the router knew it by.
 */
export const memberSchema = z.object({
    policy: z.string().uuid(),
    ip: z.string().max(45).nullable().default(null),
    ip6: z.array(z.string().max(45)).max(16).default([])
});
export type Member = z.infer<typeof memberSchema>;

const storeSchema = z.object({
    policies: z.array(policySchema).max(MAX_POLICIES).default([]),
    members: z.record(z.string(), memberSchema).default({})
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
 * One change to a router's policies at a time, each reading what the one before it
 * wrote. `change` may do work on the router first and returns the store to keep only
 * once that work held: a failure leaves the stored policies as they were.
 */
export function changeStore<T>(
    routerId: string,
    change: (store: PolicyStore) => Promise<{ store: PolicyStore; result: T }> | { store: PolicyStore; result: T }
): Promise<T> {
    const run = async () => {
        const made = await change(await readStore(routerId));
        await setSetting(policiesKey(routerId), JSON.stringify(made.store));
        return made.result;
    };
    const before = writing.get(routerId) ?? Promise.resolve();
    const next = before.then(run, run);
    writing.set(routerId, next.catch(() => undefined));
    return next;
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
