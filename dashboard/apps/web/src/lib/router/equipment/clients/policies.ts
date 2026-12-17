/**
 * Giving devices a named policy: a restriction and a speed cap set once, followed
 * by every member. Saving a policy writes it to each member's rules on the router
 * in one change, with the same undo-on-silence as any other; the names and the
 * membership are kept in `policy-store.ts`.
 *
 * Server-only.
 */

import { z } from "zod";
import * as rules from "./rules";
import * as store from "./policy-store";
import { macOf, type Client } from "./merge";
import type { Transport } from "../transport";
import { forgetClients, readClients } from "./service";
import { EquipmentRefusal, findEquipment } from "../service";
import { changeRules, refuseProtected, refuseSelf, type ChangeOutcome } from "./apply";

const router = z.string().uuid();

export const savePolicySchema = z.object({
    routerId: router,
    // Absent: a new policy.
    id: z.string().uuid().optional(),
    name: store.policySchema.shape.name,
    restriction: rules.restrictionSchema.nullable(),
    limit: rules.limitSchema.nullable()
});

export const deletePolicySchema = z.object({ routerId: router, id: z.string().uuid() });

export const assignSchema = z.object({
    routerId: router,
    mac: z
        .string()
        .transform((value) => macOf(value) ?? "")
        .refine((value) => value !== "", "badMac"),
    // Null takes the device out of its policy and its rules off the router.
    policyId: z.string().uuid().nullable(),
    confirmSelf: z.boolean().default(false)
});

async function routerOnly(routerId: string) {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    return stored;
}

/** What a policy writes for one device: its restriction, and its cap where the address is known. */
function changesFor(
    policy: store.Policy | null,
    client: Pick<Client, "mac" | "ip">
): rules.RuleChange[] {
    const out: rules.RuleChange[] = [
        { kind: "restrict", mac: client.mac, restriction: policy?.restriction ?? null }
    ];
    if (!policy?.limit) out.push({ kind: "limit", mac: client.mac, limit: null });
    else if (client.ip)
        out.push({ kind: "limit", mac: client.mac, limit: { ...policy.limit, ip: client.ip } });
    return out;
}

export interface PolicyView extends store.Policy {
    readonly members: number;
}

export async function listPolicies(routerId: string): Promise<PolicyView[]> {
    const current = await store.readStore(routerId);
    const counts = new Map<string, number>();
    for (const id of Object.values(current.members)) counts.set(id, (counts.get(id) ?? 0) + 1);
    return current.policies.map((one) => ({ ...one, members: counts.get(one.id) ?? 0 }));
}

/** Creates or changes a policy; every member's rules follow it. */
export async function savePolicy(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = savePolicySchema.parse(input);
    await routerOnly(parsed.routerId);
    const id = parsed.id ?? crypto.randomUUID();
    const policy: store.Policy = {
        id,
        name: parsed.name,
        restriction: parsed.restriction,
        limit: parsed.limit
    };
    const members = await store.changeStore(parsed.routerId, (current) => {
        const exists = current.policies.some((one) => one.id === id);
        if (parsed.id && !exists) throw new EquipmentRefusal("policyMissing");
        if (!exists && current.policies.length >= store.MAX_POLICIES)
            throw new EquipmentRefusal("policyTooMany");
        const taken = current.policies.some(
            (one) => one.id !== id && one.name.toLowerCase() === policy.name.toLowerCase()
        );
        if (taken) throw new EquipmentRefusal("policyName");
        const policies = exists
            ? current.policies.map((one) => (one.id === id ? policy : one))
            : [...current.policies, policy];
        return {
            store: { ...current, policies },
            result: Object.entries(current.members)
                .filter(([, memberOf]) => memberOf === id)
                .map(([mac]) => mac)
        };
    });
    forgetClients(parsed.routerId);
    if (members.length === 0) return "applied";
    const { clients } = await readClients(parsed.routerId, { transport, fresh: true });
    const changes = members.flatMap((mac) =>
        changesFor(policy, clients.find((one) => one.mac === mac) ?? { mac, ip: null })
    );
    return changeRules(parsed.routerId, changes, transport);
}

/** Removes a policy; its members lose its restriction and cap. */
export async function deletePolicy(input: unknown, transport?: Transport): Promise<ChangeOutcome> {
    const parsed = deletePolicySchema.parse(input);
    await routerOnly(parsed.routerId);
    const members = await store.changeStore(parsed.routerId, (current) => ({
        store: {
            policies: current.policies.filter((one) => one.id !== parsed.id),
            members: Object.fromEntries(
                Object.entries(current.members).filter(([, id]) => id !== parsed.id)
            )
        },
        result: Object.entries(current.members)
            .filter(([, id]) => id === parsed.id)
            .map(([mac]) => mac)
    }));
    forgetClients(parsed.routerId);
    if (members.length === 0) return "applied";
    return changeRules(
        parsed.routerId,
        members.flatMap((mac) => changesFor(null, { mac, ip: null })),
        transport
    );
}

/** Puts a device in a policy, or out of its one. */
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
    const current = await store.readStore(parsed.routerId);
    const policy = parsed.policyId
        ? (current.policies.find((one) => one.id === parsed.policyId) ?? null)
        : null;
    if (parsed.policyId && !policy) throw new EquipmentRefusal("policyMissing");
    if (policy?.limit && !client.ip) throw new EquipmentRefusal("clientNoAddress");
    if (policy) {
        await refuseProtected(client, stored.host);
        if (policy.restriction && policy.restriction.scope !== "destinations")
            refuseSelf(client, selfIp, parsed.confirmSelf);
    }
    // The rules first: a failed write to the router must not leave the device named as
    // belonging to a policy it has none of.
    const outcome = await changeRules(parsed.routerId, changesFor(policy, client), transport);
    await store.changeStore(parsed.routerId, (state) => {
        const members = { ...state.members };
        if (policy) members[parsed.mac] = policy.id;
        else delete members[parsed.mac];
        return { store: { ...state, members }, result: undefined };
    });
    forgetClients(parsed.routerId);
    return outcome;
}
