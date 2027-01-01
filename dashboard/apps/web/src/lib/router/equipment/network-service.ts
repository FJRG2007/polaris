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

import { detectedStarlinkPorts, noteStarlinkPorts } from "../starlink/detect";
import { filterTarget } from "./ros-dns";
import { z } from "zod";
import type { Transport } from "./transport";
import type { UnifiController } from "./unifi";
import { getHostLanIp } from "@/lib/host-address";
import { controllerAddress, controllerView, unifiControllerWanted } from "./controller-service";
import { applyLegs, detectServerPort, type LegResult, type ServerPortGuess } from "./leg-service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { portsByMac, readPortHosts, legSpecs } from "./legs";
import { carrierOf, keepsPorts } from "./carrier";
import type { StoredEquipment } from "./schema";
import { readDevices, UnifiError } from "./unifi";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { RouterOs, type RosRecord } from "./routeros";
import { syncPortalFiles } from "../portal/files";
import { preApplyBeyondKept, preApplyStem } from "./system";
import { loopGuardPorts, loopGuardState } from "./loop-guard";
import {
    diff,
    batchesOf,
    inverseScript,
    menusOf,
    released,
    rollbackJob,
    ROLLBACK_SECONDS,
    type CurrentState,
    type DesiredState,
    type Op
} from "./reconcile";
import {
    controllerOf,
    EquipmentRefusal,
    findEquipment,
    planKey,
    pppoeKey,
    refusalFrom,
    routerOf,
    storedEquipment,
    unifiMapKey,
    wanKey,
    wanMakerKey,
    wifiKey
} from "./service";
import { forgetDrift, stuckControllers } from "./wifi-drift-state";
import { wifiPasswordsRefusal } from "../wifi-breach";
import { autoPlan, parsePlanMaker, uplinksOf, wantsAutoPlan, type PlanMaker } from "./wan-auto";
import {
    EMPTY_WAN_PLAN,
    heldLines,
    isOptionalMenu,
    linesOnly,
    mergeDesired,
    takeover,
    wanDesiredState,
    dnsServersOf,
    probeOnDns,
    wanPlanSchema,
    WAN_RENDER_VERSION,
    type WanPlan,
    type WanSecrets
} from "./wan";
import { prefixLine, prefixPool } from "./ipv6";
import {
    desiredState,
    needsVlanFiltering,
    networkPlanSchema,
    EMPTY_NETWORK_PLAN,
    MAX_PLAN_PORTS,
    WIFI_PASSWORD,
    needsWifiPassword,
    wifiWithoutTrunk,
    type NetworkPlan,
    type RouterNetwork,
    type WifiSecurity
} from "./networks";

export { ROLLBACK_SECONDS };

/** What the form sends: the plan, and a Wi-Fi password only where one is new. */
export const applyInputSchema = z.object({
    routerId: z.string().uuid(),
    plan: z.unknown(),
    wifiPasswords: z
        .record(z.string(), z.string().regex(WIFI_PASSWORD, "badWifiPassword"))
        .default({}),
    /** Accepted on screen: turning the bridge's VLAN filtering back on can cut it. */
    allowFiltering: z.boolean().default(false)
});

export interface NetworkPlanView {
    readonly plan: NetworkPlan;
    /** Networks whose Wi-Fi already has a password kept: the form may leave it blank. */
    readonly passwordsKept: readonly string[];
    /** Controllers the saved Wi-Fi keeps failing to reach, by name: Polaris retries on its own. */
    readonly wifiStuck?: readonly string[];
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

/**
 * Whether something is kept under `key` that cannot be read. Applying one plan also
 * writes the other as it is kept: taken as empty, it would be removed from the router.
 */
async function unreadable(key: string, schema: z.ZodTypeAny): Promise<boolean> {
    return Boolean(await getSetting(key)) && !schema.safeParse(await readJson(key)).success;
}

/** The ports of the internet lines Polaris manages on this router. */
async function linePorts(routerId: string): Promise<string[]> {
    return (await storedWan(routerId)).lines.map((one) => one.interface);
}

/** The PPPoE passwords of one router, by the id of the line each belongs to. */
async function storedPppoe(routerId: string): Promise<Record<string, string>> {
    const opened = openText(await getSetting(pppoeKey(routerId)));
    if (!opened) return {};
    try {
        const parsed = z.record(z.string(), z.string()).safeParse(JSON.parse(opened));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/** What a plan writes as the pool its networks take their IPv6 prefix from. */
function ipv6PoolOf(wan: WanPlan): string | null {
    const line = prefixLine(wan.lines);
    return line ? prefixPool(line) : null;
}

export async function storedPasswords(routerId: string): Promise<Record<string, string>> {
    const opened = openText(await getSetting(wifiKey(routerId)));
    if (!opened) return {};
    const parsed = z.record(z.string(), z.string()).safeParse(JSON.parse(opened));
    return parsed.success ? parsed.data : {};
}

/**
 * What joining one Wi-Fi network takes, read from what Polaris applied. Null when
 * the network has no Wi-Fi or no password is kept. Read-only: nothing here writes
 * to the router or to the stored plan.
 */
export async function wifiCredentials(
    routerId: string,
    networkId: string
): Promise<{ ssid: string; password: string; hidden: boolean; security: WifiSecurity } | null> {
    const [plan, passwords] = await Promise.all([storedPlan(routerId), storedPasswords(routerId)]);
    const network = plan.networks.find((one) => one.id === networkId);
    const password = passwords[networkId];
    if (!network?.wifi || !password) return null;
    return {
        ssid: network.wifi.ssid,
        password,
        hidden: network.wifi.hidden,
        security: network.wifi.security
    };
}

export async function readNetworkPlan(routerId: string): Promise<NetworkPlanView> {
    const router = await findEquipment(routerId);
    if (router.kind !== "routeros") throw new EquipmentRefusal("missing");
    const [plan, passwords] = await Promise.all([storedPlan(routerId), storedPasswords(routerId)]);
    return {
        plan,
        passwordsKept: Object.keys(passwords),
        wifiStuck: await stuckControllers(routerId)
    };
}

/** One change at a time per router: two tabs applying would each undo the other. */
const busy = new Set<string>();

/**
 * Runs `run` holding the router. A change left unconfirmed keeps it held until the
 * router's own undo has run, so the next change is not undone with it.
 */
export async function holdingRouter<T>(routerId: string, run: () => Promise<T>): Promise<T> {
    if (busy.has(routerId)) throw new EquipmentRefusal("locked");
    busy.add(routerId);
    let held = 0;
    try {
        return await run();
    } catch (error) {
        if (error instanceof EquipmentRefusal && error.code === "unconfirmed")
            held = (ROLLBACK_SECONDS + 15) * 1000;
        throw error;
    } finally {
        if (held) setTimeout(() => busy.delete(routerId), held).unref?.();
        else busy.delete(routerId);
    }
}

async function readCurrent(
    router: RouterOs,
    menus: readonly string[]
): Promise<Map<string, RosRecord[]>> {
    const lists = await Promise.all(menus.map((menu) => router.list(menu)));
    return new Map(menus.map((menu, index) => [menu, lists[index]!]));
}

async function applyOp(router: RouterOs, op: Op): Promise<void> {
    if (op.kind === "add")
        await router.add(
            op.menu,
            op.placeBefore ? { ...op.fields, "place-before": op.placeBefore } : op.fields
        );
    else if (op.kind === "remove") await router.remove(op.menu, op.id);
    else if (op.id === "") await router.command(`${op.menu}/set`, op.fields);
    else await router.set(op.menu, op.id, op.fields);
}

/** How long writing under one undo window may take: past it the router would undo the rest as it is made. */
const WRITE_BUDGET_MS = (ROLLBACK_SECONDS - 30) * 1000;

/** The job id `/execute` hands back, or null when the router did not start one. */
export function jobIdOf(reply: unknown): string | null {
    const ret =
        typeof reply === "object" && reply !== null ? (reply as { ret?: unknown }).ret : null;
    return typeof ret === "string" && /^\*[0-9A-F]+$/.test(ret) ? ret : null;
}

export type RouterApplyOutcome = "unchanged" | "applied";

/** The plans the router was last brought to: what they set on others' records is put back. */
export interface AppliedPlans {
    readonly plan: NetworkPlan;
    readonly wan: WanPlan;
}

/**
 * Brings the router to `plan`. Throws `unconfirmed` when the router could not be
 * read back: it then undoes the change on its own within `ROLLBACK_SECONDS`. With
 * `leaveNetworks` only the internet lines are written.
 */
export async function applyToRouter(
    router: RouterOs,
    plan: NetworkPlan,
    polarisAddress: string | null,
    reconnect: () => RouterOs = () => router,
    wan: WanPlan = EMPTY_WAN_PLAN,
    previous: AppliedPlans = { plan: EMPTY_NETWORK_PLAN, wan: EMPTY_WAN_PLAN },
    controllerAddress: string | null = null,
    routerId: string | null = null,
    leaveNetworks = false,
    secrets: WanSecrets = { pppoe: new Map(), fresh: new Set() }
): Promise<RouterApplyOutcome> {
    const wasPortal = previous.plan.networks.some((one) => one.portal);
    // Portal pages go first: harmless until a Hotspot names them.
    const fileRoot = routerId
        ? await syncPortalFiles(router, routerId, plan, wasPortal, false)
        : "";
    const portalMenus = wasPortal;
    const [lists, clients, dns] = await Promise.all([
        router.list("/interface/list"),
        [...wan.lines, ...previous.wan.lines].some((line) => line.addressing === "dhcp")
            ? router.list("/ip/dhcp-client")
            : [],
        wan.lines.length > 1 || previous.wan.lines.length > 1
            ? router.one("/ip/dns").then(dnsServersOf, () => new Set<string>())
            : new Set<string>()
    ]);
    // A probe is reached through its own line only: as the router's DNS server it
    // would be lost with that line. A line already applied with it is not asked
    // about, so an unrelated network edit is never held up by it.
    const clash = probeOnDns(wan, dns, previous.wan);
    if (clash) throw new EquipmentRefusal("wanProbeIsDns", clash.probe);
    const hasLanList = lists.some(
        (one) => one.name === "LAN" && !(one.comment ?? "").startsWith("polaris:")
    );
    const gateways = new Map(
        clients
            .filter((one) => one.gateway)
            .map((one) => [one.interface ?? "", one.gateway!] as const)
    );
    const starlink = routerId
        ? await lookForStarlink(router, routerId, wan, gateways)
        : new Set<string>();
    // A line without a lease has no gateway to reach its probe through yet.
    const { held, unready } = takeover(
        previous.wan,
        wan,
        heldLines([...wan.lines, ...previous.wan.lines], clients),
        clients
    );
    if (unready) throw new EquipmentRefusal("wanNoGateway", unready.name);
    const signInHost = plan.networks.some((one) => one.portal)
        ? await import("../portal/sign-in-host")
              .then((module) => module.signInHost())
              .catch(() => null)
        : null;
    // What the Filter screen forced stays handed out when a network is applied.
    const filter =
        !leaveNetworks && plan.networks.some((one) => one.dhcp)
            ? filterTarget(await router.list("/ip/firewall/nat"))
            : null;
    const context = {
        filter,
        polarisAddress,
        hasLanList,
        controllerAddress,
        portalMenus,
        fileRoot,
        signInHost
    };
    const stateOf = (plans: AppliedPlans) => {
        const lines = wanDesiredState(plans.wan, gateways, held, dns, { secrets, starlink });
        return leaveNetworks
            ? linesOnly(lines)
            : mergeDesired(
                  desiredState(plans.plan, { ...context, ipv6Pool: ipv6PoolOf(plans.wan) }),
                  lines
              );
    };
    const next = stateOf({ plan, wan });
    const before = stateOf(previous);
    // A menu of an optional package is read only while a plan uses it, and once more
    // when the plan that used it goes away, so what Polaris added there is removed.
    const leaving = before.menus.filter(
        (menu) => isOptionalMenu(menu) && !next.menus.includes(menu)
    );
    const outcome = await applyDesired(
        router,
        {
            ...next,
            menus: [...next.menus, ...leaving],
            writable: { ...before.writable, ...next.writable },
            foreign: [...next.foreign, ...released(before, next)]
        },
        reconnect,
        undefined,
        () => keepCopy(router)
    );
    // Pages of a portal that went away are removed only once the change holds.
    if (routerId) await syncPortalFiles(router, routerId, plan, wasPortal, true).catch(() => "");
    return outcome;
}

/**
 * Brings the router to `desired` under the confirm-or-revert window: the script that
 * undoes the change is started on the router first, and canceled only once the router
 * answers a new connection. Throws `unconfirmed` when it could not be read back. A
 * state that names its `lists` is applied in batches, each under a window of its own.
 * `current` is what the router holds, when the caller has just read it.
 */
export async function applyDesired(
    router: RouterOs,
    desired: DesiredState,
    reconnect: () => RouterOs = () => router,
    current?: CurrentState,
    /** Runs once, only when something is about to be written. */
    beforeWrite?: () => Promise<void>
): Promise<RouterApplyOutcome> {
    const ops = diff(desired, current ?? (await readCurrent(router, menusOf(desired))));
    if (ops.length === 0) {
        return "unchanged";
    }
    await beforeWrite?.();
    for (const batch of batchesOf(ops, desired)) await applyOps(router, batch, reconnect);
    return "applied";
}

/**
 * A copy of the router's configuration on the router itself, taken before a
 * change. A router that cannot write one still gets the change: the undo window
 * is what protects it.
 */
export async function keepCopy(router: RouterOs, now = new Date()): Promise<void> {
    try {
        await router.command("/system/backup/save", {
            name: preApplyStem(now),
            "dont-encrypt": "yes"
        });
        for (const file of preApplyBeyondKept(await router.list("/file", [".id", "name"])))
            if (file[".id"]) await router.remove("/file", file[".id"]);
    } catch (error) {
        console.error("polaris: a copy of the router could not be kept before a change:", error);
    }
}

/** Makes `ops` under one undo window. */
export async function applyOps(
    router: RouterOs,
    ops: readonly Op[],
    reconnect: () => RouterOs
): Promise<void> {
    const job = jobIdOf(await router.command("/execute", { script: rollbackJob(ops) }));
    // Without the job nothing could put the router back: the change is not made.
    if (!job) throw new EquipmentRefusal("rejected", "no rollback job");
    const done: Op[] = [];
    const started = Date.now();
    try {
        for (const op of ops) {
            if (Date.now() - started > WRITE_BUDGET_MS)
                throw new EquipmentRefusal("unreachable", "the change took too long");
            await applyOp(router, op);
            done.push(op);
        }
    } catch (error) {
        // Still connected: undo now rather than in two minutes, and stop the job.
        await router
            .command("/execute", { script: inverseScript(done), "as-string": "" })
            .catch(() => undefined);
        await router.remove("/system/script/job", job).catch(() => undefined);
        throw error;
    }
    try {
        await reconnect().one("/system/resource");
    } catch {
        throw new EquipmentRefusal("unconfirmed");
    }
    await router.remove("/system/script/job", job).catch(() => {
        throw new EquipmentRefusal("unconfirmed");
    });
}

/* ------------------------------------------------------------------ Wi-Fi */

const mapSchema = z.record(
    z.string(),
    z.object({
        network: z.string(),
        wlan: z.string().optional(),
        /** The Wi-Fi network was last put on named groups of access points, not on all of them. */
        grouped: z.boolean().optional()
    })
);
type UnifiMap = z.infer<typeof mapSchema>;

function idOf(data: readonly unknown[]): string {
    const first = data[0] as { _id?: unknown } | undefined;
    if (typeof first?._id !== "string") throw new EquipmentRefusal("unexpected", "no id");
    return first._id;
}

/** What a Wi-Fi network broadcasts on when no band is chosen. */
const DEFAULT_BANDS = ["2g", "5g"];

/**
 * What a Wi-Fi network asks of the access points. Named groups: only those. None, as
 * every plan before groups: the controller's own assignment is left as it is, until
 * the network had been grouped and is not any more, when it goes back on all of them.
 */
function placement(
    network: RouterNetwork,
    wasGrouped: boolean,
    allGroup: string | null
): Record<string, unknown> {
    const groups = network.wifi!.apGroups;
    if (groups.length > 0) return { ap_group_mode: "groups", ap_group_ids: groups };
    if (wasGrouped && allGroup) return { ap_group_mode: "all", ap_group_ids: [allGroup] };
    return {};
}

/** Management frame protection each security mode needs: WPA3 requires it, the
 *  mixed mode offers it, and plain WPA2 is most compatible without it. */
const PMF_BY_SECURITY = { wpa2: "disabled", wpa2wpa3: "optional", wpa3: "required" } as const;

function wlanBody(
    network: RouterNetwork,
    networkconfId: string,
    password: string | undefined,
    where: Record<string, unknown> = {}
) {
    const security = network.wifi!.security;
    // UniFi's `security` is "open", "wpapsk" or "wpaeap"; an open one carries no
    // passphrase and no WPA flags.
    const mode =
        security === "open"
            ? { security: "open", wpa3_support: false, wpa3_transition: false }
            : {
                  security: "wpapsk",
                  wpa_mode: "wpa2",
                  wpa3_support: security !== "wpa2",
                  wpa3_transition: security === "wpa2wpa3",
                  // Sent every time rather than left to the controller, which keeps
                  // whatever an earlier WPA3 mode set: a WPA2 network left on
                  // "optional" management frame protection is what drops Apple
                  // phones and many smart-home devices.
                  pmf_mode: PMF_BY_SECURITY[security]
              };
    return {
        ...where,
        name: network.wifi!.ssid,
        enabled: network.wifi!.enabled,
        ...mode,
        wlan_bands: network.wifi!.bands.length ? network.wifi!.bands : DEFAULT_BANDS,
        hide_ssid: network.wifi!.hidden,
        l2_isolation: network.wifi!.isolation,
        networkconf_id: networkconfId,
        ...(password && security !== "open" ? { x_passphrase: password } : {})
    };
}

/** Fields a new Wi-Fi network copies from one the controller already has. */
const INHERITED = ["ap_group_ids", "ap_group_mode", "usergroup_id", "wlangroup_id"] as const;

/** The controller's own default among its groups, else the first. */
function defaultGroup(rows: readonly unknown[]): string | null {
    const groups = rows as { _id?: unknown; attr_hidden_id?: unknown }[];
    const isDefault = (one: { attr_hidden_id?: unknown }) =>
        String(one.attr_hidden_id ?? "").toLowerCase() === "default";
    const id = (groups.find(isDefault) ?? groups[0])?._id;
    return typeof id === "string" ? id : null;
}

/**
 * What a new Wi-Fi network needs besides its own settings. A controller refuses one
 * that names no group of access points: those of a Wi-Fi network somebody already has
 * are followed, and on a controller without any it goes on every access point. The
 * hidden network a controller keeps for itself names no group and is not followed.
 */
async function wlanDefaults(controller: UnifiController): Promise<Record<string, unknown>> {
    const existing = (await controller.wlans()) as Record<string, unknown>[];
    const template =
        existing.find((one) => Array.isArray(one.ap_group_ids) && one.ap_group_ids.length > 0) ??
        // An older controller groups by `wlangroup_id` instead.
        existing.find((one) => one.attr_hidden_id === undefined) ??
        {};
    const defaults: Record<string, unknown> = Object.fromEntries(
        INHERITED.filter((field) => template[field] !== undefined).map((field) => [
            field,
            template[field]
        ])
    );
    if (!defaults.ap_group_ids) {
        const group = defaultGroup(await missingAsNone(controller.apGroups()));
        if (group) Object.assign(defaults, { ap_group_ids: [group], ap_group_mode: "all" });
    }
    if (!defaults.usergroup_id) {
        const group = defaultGroup(await missingAsNone(controller.userGroups()));
        if (group) defaults.usergroup_id = group;
    }
    return defaults;
}

/** A list an older controller does not have is an empty one. */
async function missingAsNone(reading: Promise<unknown[]>): Promise<unknown[]> {
    try {
        return await reading;
    } catch (error) {
        if (error instanceof UnifiError && error.code === "notFound") return [];
        throw error;
    }
}

/** Changes the record `id` names, or makes a new one when there is none or it is gone. */
async function upsert(
    controller: UnifiController,
    collection: "wlanconf" | "networkconf",
    id: string | undefined,
    body: object,
    defaults: () => Promise<object> = async () => ({})
): Promise<{ id: string; made: boolean }> {
    if (id)
        try {
            await controller.update(collection, id, body);
            return { id, made: false };
        } catch (error) {
            if (!(error instanceof UnifiError && error.code === "notFound")) throw error;
        }
    const created = { ...(await defaults()), ...body };
    return { id: idOf(await controller.create(collection, created)), made: true };
}

/**
 * Brings one controller's Wi-Fi networks to the plan's. `save` is handed the map
 * after every record made, so one that fails half-way leaves none unaccounted for.
 * With `only`, the other networks are left as they are on the controller (they are
 * still the plan's, so none is taken for a removed one).
 */
export async function applyToController(
    controller: UnifiController,
    plan: NetworkPlan,
    passwords: Readonly<Record<string, string>>,
    known: UnifiMap,
    save: (map: UnifiMap) => Promise<void> = async () => undefined,
    only?: ReadonlySet<string>
): Promise<UnifiMap> {
    const map: UnifiMap = { ...known };
    const kept = new Set<string>();
    let defaults: Promise<object> | null = null;
    for (const network of plan.networks) {
        if (!network.wifi) continue;
        const ids = known[network.id];
        if (only && !only.has(network.id)) {
            kept.add(network.id);
            continue;
        }
        const networkBody = {
            name: network.name,
            purpose: "vlan-only",
            vlan_enabled: true,
            vlan: network.vlan,
            enabled: true
        };
        kept.add(network.id);
        const made = await upsert(controller, "networkconf", ids?.network, networkBody);
        map[network.id] = { network: made.id, wlan: ids?.wlan };
        if (made.made) await save(map);
        const grouped = network.wifi!.apGroups.length > 0;
        const back = !grouped && ids?.grouped === true;
        const allGroup = back ? defaultGroup(await missingAsNone(controller.apGroups())) : null;
        const body = wlanBody(
            network,
            made.id,
            passwords[network.id],
            placement(network, ids?.grouped === true, allGroup)
        );
        const wlan = await upsert(
            controller,
            "wlanconf",
            ids?.wlan,
            body,
            () => (defaults ??= wlanDefaults(controller))
        );
        map[network.id] = { network: made.id, wlan: wlan.id, ...(grouped ? { grouped } : {}) };
        if (wlan.made) await save(map);
    }
    let stranded = false;
    for (const [networkId, ids] of Object.entries(map)) {
        if (only || kept.has(networkId)) continue;
        if (ids.wlan && !(await removed(controller, "wlanconf", ids.wlan))) {
            stranded = true;
            continue;
        }
        if (!(await removed(controller, "networkconf", ids.network))) {
            map[networkId] = { network: ids.network };
            stranded = true;
            continue;
        }
        delete map[networkId];
    }
    if (stranded) {
        await save(map);
        throw new EquipmentRefusal("rejected", "a removed network is still on the controller");
    }
    return map;
}

/** Whether the record is gone: taken away now, or already missing. */
async function removed(
    controller: UnifiController,
    collection: "wlanconf" | "networkconf",
    id: string
): Promise<boolean> {
    try {
        await controller.remove(collection, id);
        return true;
    } catch (error) {
        if (error instanceof UnifiError && error.code === "notFound") return true;
        console.error(`polaris: a controller's ${collection} record could not be removed:`, error);
        return false;
    }
}

/**
 * Brings one stored controller's Wi-Fi to the plan's, keeping its map of records.
 * The one path the Apply button and the reconcile both take.
 */
export async function applyToStoredController(
    routerId: string,
    controller: StoredEquipment,
    plan: NetworkPlan,
    passwords: Readonly<Record<string, string>>,
    transport?: Transport,
    only?: ReadonlySet<string>
): Promise<void> {
    const mapKey = unifiMapKey(routerId, controller.id);
    const known = mapSchema.safeParse(await readJson(mapKey));
    const save = (map: UnifiMap) => setSetting(mapKey, JSON.stringify(map));
    await save(
        await applyToController(
            controllerOf(controller, transport),
            plan,
            passwords,
            known.success ? known.data : {},
            save,
            only
        )
    );
}

/** The ids the controller's records of one router's networks are kept under. */
export async function readUnifiMap(routerId: string, controllerId: string): Promise<UnifiMap> {
    const known = mapSchema.safeParse(await readJson(unifiMapKey(routerId, controllerId)));
    return known.success ? known.data : {};
}

export interface ApplyResult {
    readonly router: RouterApplyOutcome;
    /** Controllers whose Wi-Fi could not be brought in line, by name. */
    readonly wifiFailed: readonly string[];
    /** The plan has Wi-Fi and Polaris runs a controller that is not on the
     *  equipment list yet, so there was nowhere to send it; applying again later does. */
    readonly wifiPending: boolean;
    /** What happened to Polaris's own legs on the host: see `LegOutcome`. */
    readonly legs: LegResult;
    /** The plan as applied: the server's port may have been found on the way. */
    readonly plan: NetworkPlan;
}

export async function applyNetworkPlan(
    input: unknown,
    transport?: Transport
): Promise<ApplyResult> {
    const parsed = applyInputSchema.parse(input);
    let plan = networkPlanSchema.parse(parsed.plan);
    // Only a password typed now is asked about; one kept from before was checked
    // when it was set.
    const typed = plan.networks.flatMap((one) => {
        const password = parsed.wifiPasswords[one.id];
        return password !== undefined && needsWifiPassword(one.wifi)
            ? [{ password, identity: [one.name, one.wifi?.ssid] }]
            : [];
    });
    const refused = await wifiPasswordsRefusal(typed);
    if (refused) throw new EquipmentRefusal(refused);
    const stored = await findEquipment(parsed.routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    if (await unreadable(wanKey(stored.id), wanPlanSchema))
        throw new EquipmentRefusal("linesUnreadable");
    const passwords = { ...(await storedPasswords(stored.id)), ...parsed.wifiPasswords };
    for (const key of Object.keys(passwords))
        if (!plan.networks.some((one) => one.id === key && needsWifiPassword(one.wifi)))
            delete passwords[key];
    if (plan.networks.some((one) => needsWifiPassword(one.wifi) && !passwords[one.id]))
        throw new EquipmentRefusal("wifiPassword");
    if (wifiWithoutTrunk(plan)) plan = await withTrunkPorts(plan, stored, transport);
    if (wifiWithoutTrunk(plan)) throw new EquipmentRefusal("wifiNeedsTrunk");
    try {
        const [applied, lines] = await Promise.all([storedPlan(stored.id), linePorts(stored.id)]);
        plan = await placed(plan, routerOf(stored, transport), applied);
        plan = await withServerPort(plan, () => routerOf(stored, transport), applied, lines);
    } catch (error) {
        throw refusalFrom(error);
    }
    return holdingRouter(stored.id, async () => {
        const [previous, wan, pppoe] = await Promise.all([
            storedPlan(stored.id),
            storedWan(stored.id),
            storedPppoe(stored.id)
        ]);
        let outcome: RouterApplyOutcome;
        try {
            await keepsFiltering(
                routerOf(stored, transport),
                plan,
                previous,
                parsed.allowFiltering
            );
            outcome = await applyToRouter(
                routerOf(stored, transport),
                plan,
                await getHostLanIp(),
                () => routerOf(stored, transport, true),
                wan,
                { plan: previous, wan },
                await controllerAddress(),
                stored.id,
                false,
                { pppoe: new Map(Object.entries(pppoe)), fresh: new Set() }
            );
        } catch (error) {
            throw refusalFrom(error);
        }
        await setSetting(planKey(stored.id), JSON.stringify(plan));
        await setSetting(wifiKey(stored.id), sealText(JSON.stringify(passwords)));
        const legs = await applyLegs(plan, previous);
        // The local certificate names the server's addresses on these networks.
        const doorsOf = (one: NetworkPlan) =>
            legSpecs(one)
                .flatMap((leg) => (leg.edge ? [leg.address] : []))
                .join();
        if (doorsOf(plan) !== doorsOf(previous))
            void import("@/lib/local-ca-service")
                .then((ca) => ca.ensureLocalCa())
                .catch((error) => console.error("polaris: local certificate not reissued:", error));

        const wifiFailed: string[] = [];
        let controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
        const wantsWifi = plan.networks.some((one) => one.wifi);
        const unhanded = wantsWifi && controllers.length === 0 && (await unifiControllerWanted());
        if (unhanded) {
            // Polaris runs the controller but has not been handed it yet: the view
            // signs in (repairing its own account when needed) and lists it.
            await controllerView(transport).catch(() => undefined);
            controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
        }
        for (const controller of controllers) {
            try {
                await applyToStoredController(stored.id, controller, plan, passwords, transport);
                await forgetDrift(stored.id, controller.id);
            } catch (error) {
                console.error(
                    "polaris: Wi-Fi networks could not be applied to a controller:",
                    error
                );
                wifiFailed.push(controller.name);
            }
        }
        return {
            router: outcome,
            wifiFailed,
            wifiPending: unhanded && controllers.length === 0,
            legs,
            plan
        };
    });
}

export interface ApGroup {
    readonly id: string;
    readonly name: string;
    /** Access points in it. */
    readonly devices: number;
}

/** The groups of access points the controllers have, for a Wi-Fi network to be placed on. */
export function readApGroups(rows: readonly unknown[]): ApGroup[] {
    return rows.flatMap((row) => {
        const one = row as { _id?: unknown; name?: unknown; device_macs?: unknown };
        if (typeof one._id !== "string" || typeof one.name !== "string") return [];
        return [
            {
                id: one._id,
                name: one.name,
                devices: Array.isArray(one.device_macs) ? one.device_macs.length : 0
            }
        ];
    });
}

/** Every controller's groups of access points; `missed` when some controller could not be read. */
export async function listApGroups(
    transport?: Transport
): Promise<{ groups: ApGroup[]; missed: boolean }> {
    const controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
    const lists = await Promise.all(
        controllers.map((one) =>
            missingAsNone(controllerOf(one, transport).apGroups())
                .then(readApGroups)
                .catch(() => null)
        )
    );
    return { groups: lists.flatMap((one) => one ?? []), missed: lists.includes(null) };
}

export const applyWanSchema = z.object({
    routerId: z.string().uuid(),
    wan: z.unknown(),
    /** PPPoE passwords typed now, by line id; one left out keeps the stored one. */
    pppoePasswords: z.record(z.string().regex(/^[a-z0-9]{1,12}$/), z.string().max(128)).default({}),
    allowFiltering: z.boolean().default(false)
});

/**
 * Brings the router's internet lines to `wan`, keeping its networks as they are. With
 * both saved plans unreadable the lines go first, and the networks can follow.
 */
export async function applyWanPlan(
    input: unknown,
    transport?: Transport
): Promise<RouterApplyOutcome> {
    const parsed = applyWanSchema.parse(input);
    const wan = wanPlanSchema.parse(parsed.wan);
    const stored = await findEquipment(parsed.routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    const outcome = await applyWanIn(
        stored,
        () => wan,
        { by: "user" },
        parsed.allowFiltering,
        transport,
        parsed.pppoePasswords
    );
    return outcome ?? "unchanged";
}

/**
 * Applies the plan `choose` makes of what is saved, under the router's hold, and
 * records who made it. Null when `choose` has nothing to do.
 */
async function applyWanIn(
    stored: StoredEquipment,
    choose: (saved: WanPlan) => WanPlan | null | Promise<WanPlan | null>,
    maker: PlanMaker,
    allowFiltering: boolean,
    transport?: Transport,
    /** PPPoE passwords typed now, by line id; a line left out keeps the stored one. */
    typedPasswords: Readonly<Record<string, string>> = {},
    linesAlone = false
): Promise<RouterApplyOutcome | null> {
    const unread = await unreadable(planKey(stored.id), networkPlanSchema);
    const leaveNetworks = unread || linesAlone;
    if (unread && !(await unreadable(wanKey(stored.id), wanPlanSchema)))
        throw new EquipmentRefusal("networksUnreadable");
    return holdingRouter(stored.id, async () => {
        const [plan, previous] = await Promise.all([storedPlan(stored.id), storedWan(stored.id)]);
        const wan = await choose(previous);
        if (!wan) return null;
        const kept = await storedPppoe(stored.id);
        const passwords: Record<string, string> = {};
        const fresh = new Set<string>();
        for (const line of wan.lines) {
            if (line.addressing !== "pppoe") continue;
            const typed = typedPasswords[line.id];
            const password = typed || kept[line.id];
            if (!password) throw new EquipmentRefusal("pppoePassword", line.name);
            passwords[line.id] = password;
            if (typed && typed !== kept[line.id]) fresh.add(line.id);
        }
        let outcome: RouterApplyOutcome;
        try {
            // Lines on their own never touch the bridge's filtering.
            if (!linesAlone)
                await keepsFiltering(routerOf(stored, transport), plan, plan, allowFiltering);
            outcome = await applyToRouter(
                routerOf(stored, transport),
                plan,
                await getHostLanIp(),
                () => routerOf(stored, transport, true),
                wan,
                { plan, wan: previous },
                await controllerAddress(),
                stored.id,
                leaveNetworks,
                { pppoe: new Map(Object.entries(passwords)), fresh }
            );
        } catch (error) {
            throw refusalFrom(error);
        }
        await setSetting(wanKey(stored.id), JSON.stringify(wan));
        await setSetting(pppoeKey(stored.id), sealText(JSON.stringify(passwords)));
        await setSetting(wanMakerKey(stored.id), JSON.stringify(maker));
        await setSetting(
            wanRenderKey(stored.id),
            renderMark(await detectedStarlinkPorts(stored.id))
        );
        return outcome;
    });
}

/** A router whose internet lines Polaris just made a plan for. */
export interface FoundLines {
    readonly routerId: string;
    /** The line in use, then the ones that take over, by name. */
    readonly primary: string;
    readonly backups: readonly string[];
}

/** Uplink sets already tried, and when: a refusal is not retried every pass. */
const tried = new Map<string, number>();
export const AUTO_RETRY_MS = 30 * 60_000;

/**
 * Two or more internet lines and no plan: Polaris makes the failover plan itself and
 * applies it, the faster wired line first. The line carrying the internet is never
 * interrupted (the plan's routes are added before the old ones go, under the
 * router's own undo), and a plan a person saved is never touched. `candidates` is
 * how many lines the last status read showed, so a router with one costs nothing.
 */
export async function adoptLines(
    routerId: string,
    candidates: number,
    transport?: Transport,
    now = Date.now()
): Promise<FoundLines | null> {
    if (candidates < 2) return null;
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") return null;
    if (await unreadable(wanKey(stored.id), wanPlanSchema)) return null;
    const maker = parsePlanMaker(await getSetting(wanMakerKey(stored.id)));
    let found: FoundLines | null = null;
    try {
        const router = routerOf(stored, transport);
        const [clients, routes, addresses, interfaces, dns] = await Promise.all([
            router.list("/ip/dhcp-client"),
            router.list("/ip/route"),
            router.list("/ip/address"),
            router.list("/interface", ["name", "comment"]),
            router.one("/ip/dns").then(dnsServersOf, () => new Set<string>())
        ]);
        const arp = await router.list("/ip/arp").catch(() => []);
        const uplinks = uplinksOf({ clients, routes, addresses, interfaces, arp });
        const saved = await storedWan(stored.id);
        if (!wantsAutoPlan(saved, maker, uplinks)) return null;
        const key = `${stored.id}:${uplinks
            .map((one) => one.interface)
            .sort()
            .join(",")}`;
        if (now - (tried.get(key) ?? 0) < AUTO_RETRY_MS) return null;
        tried.set(key, now);
        const outcome = await applyWanIn(
            stored,
            (current) => {
                // Looked at again under the hold: a person may have saved one since.
                if (!wantsAutoPlan(current, maker, uplinks)) return null;
                const plan = autoPlan(uplinks, dns, current);
                if (plan) {
                    found = {
                        routerId: stored.id,
                        primary: plan.lines[0]!.name,
                        backups: plan.lines.slice(1).map((line) => line.name)
                    };
                }
                return plan;
            },
            { by: "auto" },
            false,
            transport
        );
        return outcome === null ? null : found;
    } catch (error) {
        console.error("polaris: internet lines could not be set up on their own:", error);
        return null;
    }
}

const wanRenderKey = (routerId: string) => `router.wan.render.${routerId}`;

/** What a router's line records were written from: a Starlink found later renders again. */
const renderMark = (starlink: ReadonlySet<string>) =>
    [WAN_RENDER_VERSION, ...[...starlink].sort()].join(":");

const leaseGateways = (clients: readonly RosRecord[]) =>
    new Map(
        clients
            .filter((one) => one.gateway)
            .map((one) => [one.interface ?? "", one.gateway!] as const)
    );

/** Read the router's ARP table for a Starlink router behind any line's gateway. */
async function lookForStarlink(
    router: Pick<RouterOs, "list">,
    routerId: string,
    wan: WanPlan,
    leases: ReadonlyMap<string, string>
): Promise<ReadonlySet<string>> {
    const gateways = new Map<string, string>();
    for (const line of wan.lines) {
        const gateway = line.gateway ?? leases.get(line.interface);
        if (line.addressing !== "pppoe" && gateway) gateways.set(line.interface, gateway);
    }
    if (gateways.size === 0) return detectedStarlinkPorts(routerId);
    // A table that cannot be read leaves what was found before.
    const arp = await router.list("/ip/arp").catch(() => []);
    return noteStarlinkPorts(routerId, gateways, arp);
}

/**
 * Brings a router already running a saved plan to what Polaris renders now, and
 * guards its access ports against loops when it runs no spanning tree. Only the
 * internet lines' records are written, under the router's own undo, once per
 * version.
 */
export async function refreshLines(
    routerId: string,
    transport?: Transport,
    now = Date.now()
): Promise<void> {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") return;
    const saved = await storedWan(stored.id);
    if (saved.lines.length === 0) return;
    let starlink = await detectedStarlinkPorts(stored.id);
    if (now - (tried.get(`starlink:${stored.id}`) ?? 0) >= AUTO_RETRY_MS) {
        tried.set(`starlink:${stored.id}`, now);
        const router = routerOf(stored, transport);
        const clients = await router.list("/ip/dhcp-client");
        starlink = await lookForStarlink(router, stored.id, saved, leaseGateways(clients));
    }
    if (saved.lines.length < 2) return;
    if ((await getSetting(wanRenderKey(stored.id))) === renderMark(starlink)) return;
    const key = `refresh:${stored.id}`;
    if (now - (tried.get(key) ?? 0) < AUTO_RETRY_MS) return;
    tried.set(key, now);
    try {
        const maker = parsePlanMaker(await getSetting(wanMakerKey(stored.id)));
        await guardLoops(stored, saved, transport);
        await applyWanIn(
            stored,
            (current) => current,
            maker ?? { by: "user" },
            false,
            transport,
            {},
            true
        );
    } catch (error) {
        console.error("polaris: the internet lines could not be brought up to date:", error);
    }
}

async function guardLoops(
    stored: StoredEquipment,
    wan: WanPlan,
    transport?: Transport
): Promise<void> {
    await holdingRouter(stored.id, async () => {
        const router = routerOf(stored, transport);
        const [plan, bridges, members, ethernets] = await Promise.all([
            storedPlan(stored.id),
            router.list("/interface/bridge"),
            router.list("/interface/bridge/port"),
            router.list("/interface/ethernet", [".id", "name", "loop-protect"])
        ]);
        const keep = new Set([
            ...wan.lines.map((one) => one.interface),
            ...plan.trunkPorts,
            ...(plan.serverPort ? [plan.serverPort] : [])
        ]);
        const ports = loopGuardPorts(bridges, members, ethernets, keep);
        if (ports.length > 0)
            await applyDesired(router, loopGuardState(ports), () =>
                routerOf(stored, transport, true)
            );
    });
}

export async function readWanPlan(routerId: string): Promise<WanPlan> {
    const router = await findEquipment(routerId);
    if (router.kind !== "routeros") throw new EquipmentRefusal("missing");
    return storedWan(routerId);
}

/** The lines and the ports open, with the lines whose PPPoE password is already kept. */
export async function readWanView(
    routerId: string
): Promise<{ wan: WanPlan; pppoeKept: string[] }> {
    const wan = await readWanPlan(routerId);
    return { wan, pppoeKept: Object.keys(await storedPppoe(routerId)) };
}

/** The plan put on the bridge, or on the port, its networks ride on in this router. */
async function placed(
    plan: NetworkPlan,
    router: RouterOs,
    applied: NetworkPlan
): Promise<NetworkPlan> {
    if (plan.networks.length === 0) return plan;
    const [bridges, members] = await Promise.all([
        router.list("/interface/bridge"),
        router.list("/interface/bridge/port")
    ]);
    const carrier = carrierOf(plan, bridges, members);
    if ("refusal" in carrier) {
        // Ports the router already took stay as they are: a rename is not refused for them.
        if (keepsPorts(plan, applied)) return plan;
        throw new EquipmentRefusal(carrier.refusal);
    }
    // A name the plan cannot keep would make the stored plan unreadable.
    const next = networkPlanSchema.safeParse({ ...plan, bridge: carrier.name });
    if (!next.success) throw new EquipmentRefusal("noBridge");
    return next.data;
}

/**
 * Refuses a change that would turn VLAN filtering back on in a router where somebody
 * turned it off after the last one, unless that was accepted: it can cut the bridge.
 * The first time a plan needs it, the screen has already asked.
 */
async function keepsFiltering(
    router: RouterOs,
    plan: NetworkPlan,
    previous: NetworkPlan,
    accepted: boolean
): Promise<void> {
    if (accepted || !needsVlanFiltering(plan) || !needsVlanFiltering(previous)) return;
    const bridge = (await router.list("/interface/bridge")).find((one) => one.name === plan.bridge);
    if (bridge && !["true", "yes"].includes(bridge["vlan-filtering"] ?? ""))
        throw new EquipmentRefusal("filteringOff");
}

/**
 * A plan that reaches a network but names no port to the server gets the one the
 * router has learned the server behind, when it can be found and fits the plan.
 * Otherwise the plan is applied as it is and the screen says the port is missing.
 */
async function withServerPort(
    plan: NetworkPlan,
    router: () => RouterOs,
    applied: NetworkPlan,
    lines: readonly string[]
): Promise<NetworkPlan> {
    if (plan.serverPort || !plan.networks.some((one) => one.polarisReach)) return plan;
    try {
        const guess = await detectServerPort(router(), lines);
        if (!guess.port) return plan;
        const next = networkPlanSchema.safeParse({ ...plan, serverPort: guess.port });
        return next.success ? await placed(next.data, router(), applied) : plan;
    } catch {
        return plan;
    }
}

/**
 * The router ports the access points and switches of every controller are plugged
 * into: the controller knows their MACs, and the router which port each MAC is on.
 * A controller that does not answer leaves its devices out.
 */
async function detectTrunkPorts(router: StoredEquipment, transport?: Transport): Promise<string[]> {
    const controllers = (await storedEquipment()).filter((one) => one.kind === "unifi");
    const macs = await Promise.all(
        controllers.map(async (one) => {
            try {
                return readDevices(await controllerOf(one, transport).devices())
                    .filter((device) => device.adopted && device.state === "connected")
                    .map((device) => device.mac);
            } catch (error) {
                console.error("polaris: a controller did not list its access points:", error);
                return [];
            }
        })
    );
    if (macs.flat().length === 0) return [];
    const hosts = await readPortHosts(routerOf(router, transport), await linePorts(router.id));
    return portsByMac(hosts, macs.flat()).slice(0, MAX_PLAN_PORTS);
}

/** The plan with its access point's port found, or as it came when nothing was. */
async function withTrunkPorts(
    plan: NetworkPlan,
    router: StoredEquipment,
    transport?: Transport
): Promise<NetworkPlan> {
    const trunkPorts = await detectTrunkPorts(router, transport).catch(() => []);
    const next = networkPlanSchema.safeParse({ ...plan, trunkPorts });
    return next.success ? next.data : plan;
}

/** The ports that lead to access points, for the screen to propose. */
export async function guessTrunkPorts(routerId: string, transport?: Transport): Promise<string[]> {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    try {
        return await detectTrunkPorts(stored, transport);
    } catch (error) {
        throw refusalFrom(error);
    }
}

/** The server's port, and which ports the router joins, so the screen can tell if it fits. */
export interface PlacedServerPort extends ServerPortGuess {
    readonly members: readonly RosRecord[];
}

/** The router port the Polaris server is behind, found by the MAC of its LAN interface. */
export async function guessServerPort(
    routerId: string,
    transport?: Transport
): Promise<PlacedServerPort> {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    try {
        const router = routerOf(stored, transport);
        const guess = await detectServerPort(router, await linePorts(routerId));
        const members = guess.port
            ? await router.list("/interface/bridge/port", ["interface", "bridge", "disabled"])
            : [];
        return { ...guess, members };
    } catch (error) {
        throw refusalFrom(error);
    }
}
