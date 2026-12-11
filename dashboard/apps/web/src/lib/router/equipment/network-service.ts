/**
 * Applying a network plan: the router first, under a confirm-or-revert window,
 * then the Wi-Fi networks on every UniFi controller.
 *
 * Before the router is touched, the script that undoes the change is started on
 * the router as a background job that waits `ROLLBACK_SECONDS`. The change is
 * applied, Polaris reads the router again over a new connection, and only then
 * cancels the job. A change that cut Polaris off - a bridge that started
 * filtering VLANs without the port Polaris arrives on - is undone by the router
 * itself. A change that fails half-way is undone at once.
 *
 * Server-only.
 */

import { z } from "zod";
import type { Transport } from "./transport";
import type { UnifiController } from "./unifi";
import { getHostLanIp } from "@/lib/host-address";
import { controllerAddress } from "./controller-service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { RouterOs, RouterOsError, type RosRecord } from "./routeros";
import { diff, inverseScript, menusOf, rollbackJob, ROLLBACK_SECONDS, type Op } from "./reconcile";
import { controllerOf, EquipmentRefusal, findEquipment, refusalFrom, routerOf, storedEquipment } from "./service";
import { EMPTY_WAN_PLAN, mergeDesired, wanDesiredState, wanPlanSchema, type WanPlan } from "./wan";
import {
    desiredState,
    networkPlanSchema,
    EMPTY_NETWORK_PLAN,
    WIFI_PASSWORD,
    type NetworkPlan,
    type RouterNetwork
} from "./networks";

export { ROLLBACK_SECONDS };

const planKey = (routerId: string) => `router.equipment.networks.${routerId}`;
const wanKey = (routerId: string) => `router.equipment.wan.${routerId}`;
const wifiKey = (routerId: string) => `router.equipment.wifi.${routerId}`;
const unifiMapKey = (controllerId: string) => `router.equipment.unifi-map.${controllerId}`;

/** What the form sends: the plan, and a Wi-Fi password only where one is new. */
export const applyInputSchema = z.object({
    routerId: z.string().uuid(),
    plan: z.unknown(),
    wifiPasswords: z.record(z.string(), z.string().regex(WIFI_PASSWORD, "badWifiPassword")).default({})
});

export interface NetworkPlanView {
    readonly plan: NetworkPlan;
    /** Networks whose Wi-Fi already has a password kept: the form may leave it blank. */
    readonly passwordsKept: readonly string[];
}

async function readJson(key: string): Promise<unknown> {
    const raw = await getSetting(key);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

export async function storedPlan(routerId: string): Promise<NetworkPlan> {
    const parsed = networkPlanSchema.safeParse(await readJson(planKey(routerId)));
    return parsed.success ? parsed.data : EMPTY_NETWORK_PLAN;
}

export async function storedWan(routerId: string): Promise<WanPlan> {
    const parsed = wanPlanSchema.safeParse(await readJson(wanKey(routerId)));
    return parsed.success ? parsed.data : EMPTY_WAN_PLAN;
}

async function storedPasswords(routerId: string): Promise<Record<string, string>> {
    const opened = openText(await getSetting(wifiKey(routerId)));
    if (!opened) return {};
    const parsed = z.record(z.string(), z.string()).safeParse(JSON.parse(opened));
    return parsed.success ? parsed.data : {};
}

export async function readNetworkPlan(routerId: string): Promise<NetworkPlanView> {
    const router = await findEquipment(routerId);
    if (router.kind !== "routeros") throw new EquipmentRefusal("missing");
    const [plan, passwords] = await Promise.all([storedPlan(routerId), storedPasswords(routerId)]);
    return { plan, passwordsKept: Object.keys(passwords) };
}

/** One change at a time per router: two tabs applying would each undo the other. */
const busy = new Set<string>();

async function readCurrent(router: RouterOs, menus: readonly string[]): Promise<Map<string, RosRecord[]>> {
    const lists = await Promise.all(menus.map((menu) => router.list(menu)));
    return new Map(menus.map((menu, index) => [menu, lists[index]!]));
}

async function applyOp(router: RouterOs, op: Op): Promise<void> {
    if (op.kind === "add")
        await router.add(op.menu, op.placeBefore ? { ...op.fields, "place-before": op.placeBefore } : op.fields);
    else if (op.kind === "remove") await router.remove(op.menu, op.id);
    else if (op.id === "") await router.command(`${op.menu}/set`, op.fields);
    else await router.set(op.menu, op.id, op.fields);
}

/** The job id `/execute` hands back, or null when the router did not start one. */
export function jobIdOf(reply: unknown): string | null {
    const ret = typeof reply === "object" && reply !== null ? (reply as { ret?: unknown }).ret : null;
    return typeof ret === "string" && /^\*[0-9A-F]+$/.test(ret) ? ret : null;
}

export type RouterApplyOutcome = "unchanged" | "applied";

/**
 * Brings the router to `plan`. Throws `unconfirmed` when the router could not be
 * read back: it then undoes the change on its own within `ROLLBACK_SECONDS`.
 */
export async function applyToRouter(
    router: RouterOs,
    plan: NetworkPlan,
    polarisAddress: string | null,
    reconnect: () => RouterOs = () => router,
    wan: WanPlan = EMPTY_WAN_PLAN,
    controllerAddress: string | null = null
): Promise<RouterApplyOutcome> {
    const [lists, clients] = await Promise.all([
        router.list("/interface/list"),
        wan.lines.some((line) => line.addressing === "dhcp") ? router.list("/ip/dhcp-client") : []
    ]);
    const hasLanList = lists.some((one) => one.name === "LAN" && !(one.comment ?? "").startsWith("polaris:"));
    const gateways = new Map(
        clients.filter((one) => one.gateway).map((one) => [one.interface ?? "", one.gateway!] as const)
    );
    // A line without a lease has no gateway to reach its probe through yet.
    for (const line of wan.lines)
        if (line.addressing === "dhcp" && !gateways.has(line.interface))
            throw new EquipmentRefusal("wanNoGateway", line.name);
    const desired = mergeDesired(
        desiredState(plan, { polarisAddress, hasLanList, controllerAddress }),
        wanDesiredState(wan, gateways)
    );
    const ops = diff(desired, await readCurrent(router, menusOf(desired)));
    if (ops.length === 0) return "unchanged";

    const job = jobIdOf(await router.command("/execute", { script: rollbackJob(ops) }));
    // Without the job nothing could put the router back: the change is not made.
    if (!job) throw new EquipmentRefusal("rejected", "no rollback job");
    const done: Op[] = [];
    try {
        for (const op of ops) {
            await applyOp(router, op);
            done.push(op);
        }
    } catch (error) {
        // Still connected: undo now rather than in two minutes, and stop the job.
        await router.command("/execute", { script: inverseScript(done), "as-string": "" }).catch(() => undefined);
        await router.remove("/system/script/job", job).catch(() => undefined);
        throw error;
    }
    try {
        await reconnect().one("/system/resource");
    } catch {
        throw new EquipmentRefusal("unconfirmed");
    }
    await router.remove("/system/script/job", job).catch((error: unknown) => {
        // Gone already means the undo ran: the change is not in place.
        if (error instanceof RouterOsError && error.code === "notFound") throw new EquipmentRefusal("unconfirmed");
        throw error;
    });
    return "applied";
}

/* ------------------------------------------------------------------ Wi-Fi */

const mapSchema = z.record(z.string(), z.object({ network: z.string(), wlan: z.string() }));
type UnifiMap = z.infer<typeof mapSchema>;

function idOf(data: readonly unknown[]): string {
    const first = data[0] as { _id?: unknown } | undefined;
    if (typeof first?._id !== "string") throw new EquipmentRefusal("unexpected", "no id");
    return first._id;
}

function wlanBody(network: RouterNetwork, networkconfId: string, password: string | undefined) {
    const security = network.wifi!.security;
    return {
        name: network.wifi!.ssid,
        enabled: true,
        security: "wpapsk",
        wpa_mode: "wpa2",
        wpa3_support: security !== "wpa2",
        wpa3_transition: security === "wpa2wpa3",
        networkconf_id: networkconfId,
        ...(password ? { x_passphrase: password } : {})
    };
}

/** Fields a new Wi-Fi network copies from one the controller already has. */
const INHERITED = ["ap_group_ids", "usergroup_id", "wlangroup_id"] as const;

/** Brings one controller's Wi-Fi networks to the plan's. */
export async function applyToController(
    controller: UnifiController,
    plan: NetworkPlan,
    passwords: Readonly<Record<string, string>>,
    known: UnifiMap
): Promise<UnifiMap> {
    const next: UnifiMap = {};
    const existing = (await controller.wlans()) as Record<string, unknown>[];
    const template = existing[0] ?? {};
    const inherited = Object.fromEntries(
        INHERITED.filter((field) => template[field] !== undefined).map((field) => [field, template[field]])
    );
    for (const network of plan.networks) {
        if (!network.wifi) continue;
        const ids = known[network.id];
        const networkBody = {
            name: network.name,
            purpose: "vlan-only",
            vlan_enabled: true,
            vlan: network.vlan,
            enabled: true
        };
        const networkId = ids
            ? (await controller.update("networkconf", ids.network, networkBody), ids.network)
            : idOf(await controller.create("networkconf", networkBody));
        const body = wlanBody(network, networkId, passwords[network.id]);
        const wlanId = ids
            ? (await controller.update("wlanconf", ids.wlan, body), ids.wlan)
            : idOf(await controller.create("wlanconf", { ...inherited, ...body }));
        next[network.id] = { network: networkId, wlan: wlanId };
    }
    for (const [networkId, ids] of Object.entries(known)) {
        if (next[networkId]) continue;
        await controller.remove("wlanconf", ids.wlan).catch(() => undefined);
        await controller.remove("networkconf", ids.network).catch(() => undefined);
    }
    return next;
}

export interface ApplyResult {
    readonly router: RouterApplyOutcome;
    /** Controllers whose Wi-Fi could not be brought in line, by name. */
    readonly wifiFailed: readonly string[];
}

export async function applyNetworkPlan(input: unknown, transport?: Transport): Promise<ApplyResult> {
    const parsed = applyInputSchema.parse(input);
    const plan = networkPlanSchema.parse(parsed.plan);
    const stored = await findEquipment(parsed.routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    const passwords = { ...(await storedPasswords(stored.id)), ...parsed.wifiPasswords };
    for (const key of Object.keys(passwords))
        if (!plan.networks.some((one) => one.id === key && one.wifi)) delete passwords[key];
    if (plan.networks.some((one) => one.wifi && !passwords[one.id]))
        throw new EquipmentRefusal("wifiPassword");
    if (busy.has(stored.id)) throw new EquipmentRefusal("locked");
    busy.add(stored.id);
    try {
        let outcome: RouterApplyOutcome;
        try {
            outcome = await applyToRouter(
                routerOf(stored, transport),
                plan,
                await getHostLanIp(),
                () => routerOf(stored, transport, true),
                await storedWan(stored.id),
                await controllerAddress()
            );
        } catch (error) {
            throw refusalFrom(error);
        }
        await setSetting(planKey(stored.id), JSON.stringify(plan));
        await setSetting(wifiKey(stored.id), sealText(JSON.stringify(passwords)));

        const wifiFailed: string[] = [];
        for (const controller of (await storedEquipment()).filter((one) => one.kind === "unifi")) {
            const known = mapSchema.safeParse(await readJson(unifiMapKey(controller.id)));
            try {
                const next = await applyToController(
                    controllerOf(controller, transport),
                    plan,
                    passwords,
                    known.success ? known.data : {}
                );
                await setSetting(unifiMapKey(controller.id), JSON.stringify(next));
            } catch (error) {
                console.error("polaris: Wi-Fi networks could not be applied to a controller:", error);
                wifiFailed.push(controller.name);
            }
        }
        return { router: outcome, wifiFailed };
    } finally {
        busy.delete(stored.id);
    }
}

export const applyWanSchema = z.object({ routerId: z.string().uuid(), wan: z.unknown() });

/** Brings the router's internet lines to `wan`, keeping its networks as they are. */
export async function applyWanPlan(input: unknown, transport?: Transport): Promise<RouterApplyOutcome> {
    const parsed = applyWanSchema.parse(input);
    const wan = wanPlanSchema.parse(parsed.wan);
    const stored = await findEquipment(parsed.routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    if (busy.has(stored.id)) throw new EquipmentRefusal("locked");
    busy.add(stored.id);
    try {
        const outcome = await applyToRouter(
            routerOf(stored, transport),
            await storedPlan(stored.id),
            await getHostLanIp(),
            () => routerOf(stored, transport, true),
            wan,
            await controllerAddress()
        ).catch((error: unknown) => {
            throw refusalFrom(error);
        });
        await setSetting(wanKey(stored.id), JSON.stringify(wan));
        return outcome;
    } finally {
        busy.delete(stored.id);
    }
}

export async function readWanPlan(routerId: string): Promise<WanPlan> {
    const router = await findEquipment(routerId);
    if (router.kind !== "routeros") throw new EquipmentRefusal("missing");
    return storedWan(routerId);
}
