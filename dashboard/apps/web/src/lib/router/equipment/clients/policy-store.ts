/**
 * Named policies for the devices on a router, and which device was given which.
 *
 * A policy is a restriction (internet, destinations, hours) and a speed cap that
 * can be given to any number of devices by one click, the way UniFi's client groups
 * and Firewalla's groups are used: change the policy once and every member follows.
 * The rules themselves live on the router (`rules.ts`) and are read back from it;
 * what is kept here is only the names and who belongs to which, which no router
 * can hold.
 *
 * Server-only.
 */

import { z } from "zod";
import * as rules from "./rules";
import { macOf } from "./merge";
import { getSetting, setSetting } from "@/lib/setting-store";
import { policiesKey } from "../service";

export const MAX_POLICIES = 32;
export const MAX_MEMBERS = 2048;

export const policySchema = z.object({
    id: z.string().uuid(),
    name: z.string().trim().min(1, "policyName").max(40, "policyName").regex(/^[^\p{Cc}]*$/u, "policyName"),
    restriction: rules.restrictionSchema.nullable().default(null),
    limit: rules.limitSchema.nullable().default(null)
});
export type Policy = z.infer<typeof policySchema>;

const storeSchema = z.object({
    policies: z.array(policySchema).max(MAX_POLICIES).default([]),
    members: z.record(z.string(), z.string().uuid()).default({})
});
export type PolicyStore = z.infer<typeof storeSchema>;

export async function readStore(routerId: string): Promise<PolicyStore> {
    const raw = await getSetting(policiesKey(routerId));
    if (!raw) return { policies: [], members: {} };
    try {
        const parsed = storeSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : { policies: [], members: {} };
    } catch {
        return { policies: [], members: {} };
    }
}

let writing: Promise<unknown> = Promise.resolve();

/** One change to a router's policies at a time, each reading what the one before it wrote. */
export function changeStore<T>(
    routerId: string,
    change: (store: PolicyStore) => { store: PolicyStore; result: T }
): Promise<T> {
    const run = async () => {
        const made = change(await readStore(routerId));
        await setSetting(policiesKey(routerId), JSON.stringify(made.store));
        return made.result;
    };
    const next = writing.then(run, run);
    writing = next.catch(() => undefined);
    return next;
}

/** MAC -> the policy it was given, for the device list. */
export async function memberPolicies(
    routerId: string
): Promise<Record<string, { id: string; name: string }>> {
    const store = await readStore(routerId);
    const named = new Map(store.policies.map((one) => [one.id, one]));
    const out: Record<string, { id: string; name: string }> = {};
    for (const [mac, id] of Object.entries(store.members)) {
        const found = named.get(id);
        const normal = macOf(mac);
        if (found && normal) out[normal] = { id: found.id, name: found.name };
    }
    return out;
}
