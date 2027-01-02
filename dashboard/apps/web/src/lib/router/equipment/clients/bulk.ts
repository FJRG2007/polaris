/**
 * One change to several devices at once. The router is written once for all of
 * them, under its undo window, and every device answers for itself: done, or the
 * reason it was left out.
 *
 * Nothing the network stands on is ever cut off in a sweep - the router, the
 * access points, the machine Polaris runs on - and neither is the operator's own
 * device: a single device can be confirmed, a selection cannot.
 *
 * Server-only.
 */

import * as merge from "./merge";
import * as rules from "./rules";
import { commit } from "./policies";
import { changeRules } from "./apply";
import * as known from "./known-store";
import * as access from "../access/service";
import { MAX_BULK } from "../access/shapes";
import * as policyStore from "./policy-store";
import type { Transport } from "../transport";
import { isHostOf } from "@/lib/vpn/networks";
import { nativeView } from "../inform/service";
import { networkPlanSchema } from "../networks";
import { getHostLanIp } from "@/lib/host-address";
import { csvCell } from "@/lib/access/grant-use-csv";
import { forgetClients, readClients } from "./service";
import { bulkSchema, selectionSchema } from "./bulk-shapes";
import { applyNetworkPlan, storedPlan } from "../network-service";
import { dropFromWifi, isControllerRefusal, refuseOnWifi } from "./wifi-access";
import { EquipmentRefusal, findRouter, refusalFrom, type EquipmentRefusalCode } from "../service";

/** Controllers are asked about a few devices at a time. */
const WIFI_AT_ONCE = 4;

export interface BulkFailure {
    readonly mac: string;
    readonly name: string;
    readonly code: EquipmentRefusalCode;
}

export interface BulkResult {
    readonly done: readonly string[];
    readonly failed: readonly BulkFailure[];
    /** Done on the router, but a Wi-Fi controller did not take its part. */
    readonly wifiMissed: boolean;
}

async function inTurns<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
    for (let at = 0; at < items.length; at += WIFI_AT_ONCE)
        await Promise.all(items.slice(at, at + WIFI_AT_ONCE).map(run));
}

export async function runBulk(
    input: unknown,
    transport?: Transport,
    selfIp?: string | null
): Promise<BulkResult> {
    const { routerId, macs, action } = bulkSchema.parse(input);
    const stored = await findRouter(routerId);
    const read = await readClients(routerId, { transport, fresh: true });
    const byMac = new Map(read.clients.map((one) => [one.mac, one]));
    const done: string[] = [];
    const failed: BulkFailure[] = [];
    let wifiMissed = false;

    const refuse = (mac: string, code: EquipmentRefusalCode) =>
        void failed.push({ mac, name: byMac.get(mac)?.name ?? "", code });

    /** The devices `reason` has nothing against; the others are refused with it. */
    function eligible(
        list: readonly string[],
        reason: (client: merge.Client) => EquipmentRefusalCode | null = () => null
    ): merge.Client[] {
        return list.flatMap((mac) => {
            const client = byMac.get(mac);
            const code = client ? reason(client) : "missing";
            if (code) refuse(mac, code);
            return client && !code ? [client] : [];
        });
    }

    /** Runs one write for all of `list`: done together, or refused together. */
    async function together(
        list: readonly merge.Client[],
        write: () => Promise<unknown>
    ): Promise<boolean> {
        if (list.length === 0) return false;
        try {
            await write();
        } catch (error) {
            const { code } = refusalFrom(error);
            for (const one of list) refuse(one.mac, code);
            return false;
        }
        done.push(...list.map((one) => one.mac));
        return true;
    }

    const [lan, view] = await Promise.all([getHostLanIp(), nativeView()]);
    const accessPoints = new Set(
        [
            ...view.devices.map((one) => one.mac),
            ...read.clients.map((one) => (one.path?.kind === "wifi" ? one.path.apMac : ""))
        ].flatMap((mac) => merge.macOf(mac) ?? [])
    );
    const network = (client: merge.Client): EquipmentRefusalCode | null =>
        accessPoints.has(client.mac) ||
        merge.holdsAddress(client, stored.host) ||
        merge.holdsAddress(client, lan)
            ? "clientProtected"
            : null;
    const cutOff = (client: merge.Client): EquipmentRefusalCode | null =>
        network(client) ?? (merge.holdsAddress(client, selfIp) ? "clientSelf" : null);
    const write = (list: readonly merge.Client[], change: (mac: string) => rules.RuleChange) =>
        together(list, () =>
            changeRules(
                routerId,
                list.map((one) => change(one.mac)),
                transport
            )
        );

    if (action.type === "block" && action.blocked) {
        const list = eligible(macs, cutOff);
        if (await write(list, (mac) => ({ kind: "block", mac, on: true })))
            await inTurns(list, (one) =>
                refuseOnWifi(one.mac, true, transport).catch((error: unknown) => {
                    console.error("polaris: a blocked device stays on the Wi-Fi:", error);
                    wifiMissed = true;
                })
            );
    } else if (action.type === "block") {
        // Off the controllers first: one that does not answer leaves the device banned.
        const lifted: merge.Client[] = [];
        await inTurns(eligible(macs), async (one) => {
            try {
                await refuseOnWifi(one.mac, false, transport);
            } catch (error) {
                if (!isControllerRefusal(error)) {
                    refusalFrom(error);
                    console.error("polaris: a controller could not lift a ban:", error);
                    return refuse(one.mac, "clientWifiDown");
                }
                wifiMissed = true;
            }
            lifted.push(one);
        });
        await write(lifted, (mac) => ({ kind: "block", mac, on: false }));
    } else if (action.type === "timeout") {
        const { minutes } = action;
        const list = eligible(macs, (one) =>
            minutes === null ? null : one.blocked ? "clientAlreadyOut" : cutOff(one)
        );
        await write(list, (mac) => ({ kind: "timeout", mac, minutes }));
    } else if (action.type === "kick") {
        const list = eligible(macs, (one) =>
            one.blocked || one.timeoutUntil
                ? "clientAlreadyOut"
                : !one.online
                  ? "clientOffline"
                  : cutOff(one)
        );
        const wired: merge.Client[] = [];
        await inTurns(list, async (one) => {
            if (await dropFromWifi(one.mac, transport)) done.push(one.mac);
            else wired.push(one);
        });
        await write(wired, (mac) => ({ kind: "timeout", mac, minutes: 1 }));
        forgetClients(routerId);
    } else if (action.type === "policy") {
        const held = await policyStore.readStore(routerId);
        const policy = held.policies.find((one) => one.id === action.policyId) ?? null;
        if (action.policyId && !policy) throw new EquipmentRefusal("policyMissing");
        const cuts = policy?.restriction && policy.restriction.scope !== "destinations";
        const list = eligible(macs, (one) => {
            if (!policy) return null;
            if (policy.limit && !one.ip) return "clientNoAddress";
            return cuts ? cutOff(one) : network(one);
        });
        await together(list, () =>
            commit(routerId, read, transport, (current) => {
                if (policy && !current.policies.some((one) => one.id === policy.id))
                    throw new EquipmentRefusal("policyMissing");
                const members = { ...current.members };
                for (const one of list)
                    if (policy)
                        members[one.mac] = {
                            ...(members[one.mac] ?? { ips: [], ip6: [] }),
                            policy: policy.id
                        };
                    else delete members[one.mac];
                return { ...current, members };
            })
        );
        forgetClients(routerId);
    } else if (action.type === "access") {
        const planned = new Set((await storedPlan(routerId)).networks.map((one) => one.id));
        const list = eligible(macs, (one) => {
            if (!one.network || !planned.has(one.network.id)) return "clientNoNetwork";
            return action.decision === "deny" ? cutOff(one) : null;
        });
        for (const networkId of new Set(list.map((one) => one.network!.id))) {
            const here = list.filter((one) => one.network!.id === networkId);
            for (let at = 0; at < here.length; at += MAX_BULK) {
                const part = here.slice(at, at + MAX_BULK);
                const asked = {
                    routerId,
                    networkId,
                    macs: part.map((one) => one.mac),
                    decision: action.decision
                };
                await together(part, () => access.decide(asked, transport, selfIp));
            }
        }
    } else if (action.type === "fixed") {
        const plan = await storedPlan(routerId);
        const reserved = new Set(
            plan.networks.flatMap((one) => one.reservations.map((held) => held.mac))
        );
        const added = new Map<string, { mac: string; address: string }[]>();
        const changed: merge.Client[] = [];
        for (const one of eligible(macs)) {
            // Already as asked: nothing to write.
            if (reserved.has(one.mac) === action.fixed) {
                if (!action.fixed && one.fixed) refuse(one.mac, "clientAlreadyFixed");
                else done.push(one.mac);
                continue;
            }
            if (!action.fixed) {
                changed.push(one);
                continue;
            }
            const home = plan.networks.find(
                (net) => net.dhcp && one.ip && isHostOf(net.cidr, one.ip)
            );
            if (one.fixed) refuse(one.mac, "clientAlreadyFixed");
            else if (!one.ip) refuse(one.mac, "clientNoAddress");
            else if (!home) refuse(one.mac, "clientNoNetwork");
            else {
                const address = { mac: one.mac, address: one.ip };
                added.set(home.id, [...(added.get(home.id) ?? []), address]);
                changed.push(one);
            }
        }
        const released = new Set(action.fixed ? [] : changed.map((one) => one.mac));
        await together(changed, async () => {
            const next = networkPlanSchema.safeParse({
                ...plan,
                networks: plan.networks.map((net) => ({
                    ...net,
                    reservations: [
                        ...net.reservations.filter((held) => !released.has(held.mac)),
                        ...(added.get(net.id) ?? [])
                    ]
                }))
            });
            if (!next.success)
                throw new EquipmentRefusal("clientRefused", next.error.issues[0]?.message ?? "");
            await applyNetworkPlan(
                { routerId, plan: next.data, allowFiltering: action.allowFiltering },
                transport
            );
        });
        forgetClients(routerId);
    } else {
        // Only what is gone: a device with a lease or a rule would be listed again.
        const list = eligible(macs, (one) => {
            if (one.online) return "clientOnline";
            if (one.blocked || one.timeoutUntil || one.restriction || one.limit || one.policy)
                return "clientHasRules";
            return one.lease || one.fixed ? "clientLeased" : null;
        });
        await together(list, () =>
            known.forgetDevices(
                routerId,
                list.map((one) => one.mac)
            )
        );
        forgetClients(routerId);
    }
    return { done, failed, wifiMissed };
}

/** The selected devices as a CSV a spreadsheet opens safely. */
export async function exportClients(input: unknown, transport?: Transport): Promise<string> {
    const { routerId, macs } = selectionSchema.parse(input);
    await findRouter(routerId);
    const read = await readClients(routerId, { transport });
    const wanted = new Set(macs);
    const lines = read.clients
        .filter((one) => wanted.has(one.mac))
        .map((one) =>
            [
                one.name,
                one.mac,
                one.ip ?? "",
                one.vendor ?? "",
                one.network?.name ?? "",
                one.path?.kind ?? "",
                one.online ? "online" : "offline",
                one.lastSeen ?? ""
            ]
                .map(csvCell)
                .join(",")
        );
    const head = "name,mac,ip,maker,network,connection,status,last_seen";
    return [head, ...lines].join("\r\n") + "\r\n";
}
