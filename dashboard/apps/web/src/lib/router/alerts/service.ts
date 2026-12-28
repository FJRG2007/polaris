/**
 * Router equipment alerts: a line that drops, an access point that goes quiet, a
 * new device on a network, a router Polaris cannot reach, a change a router
 * refused. They go out through the ordinary notification catalog, so what is
 * heard and by whom is each person's own setting.
 *
 * Nothing here asks a router for more than the rest of Router already does: the
 * pass reads a status the Equipment screen read a moment ago when there is one,
 * the device list from the same held read the Clients screen uses, and the
 * access points Polaris adopted itself from the informs it holds in memory.
 *
 * Server-only.
 */

import * as rules from "./rules";
import { recordLineOutages } from "./line-store";
import { usersWithPermission } from "@polaris/auth";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { getSetting, setSetting } from "@/lib/setting-store";
import { notifyOperators } from "@/lib/notifications/operators";
import { nativeView } from "@/lib/router/equipment/inform/service";
import { durationSeconds } from "@/lib/router/equipment/firewall-time";
import {
    adoptLines,
    readWanPlan,
    refreshLines,
    storedPlan,
    type FoundLines
} from "@/lib/router/equipment/network-service";
import { readClients } from "@/lib/router/equipment/clients/service";
import type { EquipmentRefusalCode, EquipmentReading } from "@/lib/router/equipment/service";
import {
    EquipmentRefusal,
    listEquipment,
    observedReading,
    readEquipment
} from "@/lib/router/equipment/service";

const WATCH_KEY = "router.alerts.state";
const BOOT_KEY = "router.alerts.boots";
const NATIVE_SCOPE = "native";
/** A status read this recently, by anyone, is what the pass uses. */
const FRESH_MS = 30_000;
const EQUIPMENT_HREF = "/router/equipment";
const CLIENTS_HREF = "/router/clients";
const CONNECTIVITY_HREF = "/router/connectivity";

type Words = (t: NamespaceTranslator<"notices">) => { title: string; body: string };

interface Context {
    readonly routerName: string;
}

function listed(
    t: NamespaceTranslator<"notices">,
    names: readonly string[],
    count: number
): string {
    const shown = names.join(", ");
    return count > names.length
        ? t("routerAlerts.andMore", { names: shown, others: count - names.length })
        : shown;
}

function lasted(t: NamespaceTranslator<"notices">, ms: number): string {
    const { value, unit } = rules.span(ms);
    return t(`routerAlerts.duration.${unit}`, { value });
}

function wordsOf(notice: rules.Notice, context: Context): Words {
    const router = context.routerName;
    return (t) => {
        const names = listed(t, notice.names, notice.count);
        switch (notice.event) {
            case "network.routerLineDown":
                return {
                    title: t("routerAlerts.lineDownTitle", { count: notice.count }),
                    body: t("routerAlerts.lineDownBody", { router, names })
                };
            case "network.routerLineUp":
                return {
                    title: t("routerAlerts.lineUpTitle", { count: notice.count }),
                    body: t("routerAlerts.lineUpBody", {
                        router,
                        names,
                        duration: lasted(t, notice.downMs ?? 0)
                    })
                };
            case "network.routerApOffline":
                return {
                    title: t("routerAlerts.apOfflineTitle", { count: notice.count }),
                    body: t("routerAlerts.apOfflineBody", { names })
                };
            case "network.routerApOnline":
                return {
                    title: t("routerAlerts.apOnlineTitle", { count: notice.count }),
                    body: t("routerAlerts.apOnlineBody", {
                        names,
                        duration: lasted(t, notice.downMs ?? 0)
                    })
                };
            case "network.routerNewDevice":
                return {
                    title: t("routerAlerts.newDeviceTitle", { count: notice.count }),
                    body: t("routerAlerts.newDeviceBody", {
                        count: notice.count,
                        network: notice.networkName ?? t("routerAlerts.noNetwork")
                    })
                };
            case "network.routerRebooted":
                return {
                    title: t("routerAlerts.rebootedTitle", { router }),
                    body: t("routerAlerts.rebootedBody", { router })
                };
            case "network.routerApRebooted":
                return {
                    title: t("routerAlerts.apRebootedTitle", { count: notice.count }),
                    body: t("routerAlerts.apRebootedBody", { names })
                };
            default:
                return {
                    title: t("routerAlerts.unreachableTitle", { router }),
                    body: t("routerAlerts.unreachableBody", { router })
                };
        }
    };
}

const HREF_OF: Record<rules.AlertEvent, string> = {
    "network.routerLineDown": CONNECTIVITY_HREF,
    "network.routerLineUp": CONNECTIVITY_HREF,
    "network.routerApOffline": EQUIPMENT_HREF,
    "network.routerApOnline": EQUIPMENT_HREF,
    "network.routerNewDevice": CLIENTS_HREF,
    "network.routerApplyFailed": EQUIPMENT_HREF,
    "network.routerUnreachable": EQUIPMENT_HREF,
    "network.routerRebooted": EQUIPMENT_HREF,
    "network.routerApRebooted": EQUIPMENT_HREF
};

const LEVEL_OF: Partial<Record<rules.AlertEvent, "success" | "info">> = {
    "network.routerLineUp": "success",
    "network.routerApOnline": "success",
    "network.routerNewDevice": "info"
};

async function announce(notice: rules.Notice, context: Context): Promise<void> {
    await notifyOperators({
        permission: "system.manage",
        event: notice.event,
        title: notice.event,
        body: notice.event,
        href: HREF_OF[notice.event],
        level: LEVEL_OF[notice.event] ?? "warning",
        say: wordsOf(notice, context),
        metadata: { routerId: notice.routerId }
    });
}

export async function readWatches(): Promise<rules.Watches> {
    const raw = await getSetting(WATCH_KEY);
    if (!raw) return {};
    try {
        const parsed = rules.watchesSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

async function readBoots(): Promise<rules.Boots> {
    const raw = await getSetting(BOOT_KEY);
    if (!raw) return {};
    try {
        const parsed = rules.bootsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

async function reading(id: string, now: number): Promise<EquipmentReading> {
    return observedReading(id, now, FRESH_MS) ?? (await readEquipment(id));
}

interface Seen {
    readonly up: Map<string, boolean>;
    readonly names: Map<string, string>;
    /** Routers that did not answer: what they held is left as it was. */
    readonly silent: Set<string>;
    /** Internet lines each router showed in this pass, for the ones with two or more. */
    readonly lines: Map<string, number>;
    /** Seconds each router and access point says it has been up. */
    readonly uptimes: Map<string, number>;
    /** Each line's address, by key. */
    readonly addresses: Map<string, string>;
}

/** What this pass observes of every router, controller and adopted access point. */
async function observe(now: number): Promise<Seen> {
    const seen: Seen = {
        up: new Map(),
        names: new Map(),
        silent: new Set(),
        lines: new Map(),
        uptimes: new Map(),
        addresses: new Map()
    };
    for (const one of await listEquipment()) {
        const answer = await reading(one.id, now);
        seen.names.set(rules.routerKey(one.id), one.name);
        seen.up.set(rules.routerKey(one.id), answer.ok);
        if (!answer.ok) {
            seen.silent.add(one.id);
            continue;
        }
        const status = answer.reading;
        if (status.kind === "routeros") {
            const uptime = durationSeconds(status.status.uptime);
            if (uptime !== null) seen.uptimes.set(rules.routerKey(one.id), uptime);
            seen.lines.set(
                one.id,
                status.status.wans.filter((wan) => wan.status.toLowerCase() === "bound" || wan.status === "static")
                    .length
            );
            // A line is told by the name it was given, not by its port.
            const planned = await readWanPlan(one.id).then(
                (plan) => new Map(plan.lines.map((line) => [line.interface, line.name])),
                () => new Map<string, string>()
            );
            for (const wan of status.status.wans) {
                const name = wan.interface || wan.gateway || "";
                if (name === "") continue;
                const state = wan.status.toLowerCase();
                const key = rules.lineKey(one.id, name);
                const reached = state === "static" ? wan.unreachable !== true : state === "bound";
                // A line with a lease and no internet behind it is down too.
                seen.up.set(key, reached && wan.noInternet !== true);
                seen.names.set(key, planned.get(name) ?? name);
                if (wan.address) seen.addresses.set(key, wan.address);
            }
            continue;
        }
        for (const device of status.status.devices) {
            if (device.type !== "uap" || !device.adopted || device.state === "pending") continue;
            const key = rules.accessPointKey(one.id, device.mac);
            seen.up.set(key, device.state === "connected");
            if (device.state === "connected" && device.uptime !== null)
                seen.uptimes.set(key, device.uptime);
            seen.names.set(key, device.name || device.model || device.mac);
        }
    }
    for (const device of (await nativeView(now)).devices) {
        // Never heard since Polaris started: nothing to say it went quiet.
        if (device.stage !== "adopted" || device.reading === null) continue;
        const key = rules.accessPointKey(NATIVE_SCOPE, device.mac);
        seen.up.set(key, device.online);
        if (device.online && device.reading.uptime !== null)
            seen.uptimes.set(key, device.reading.uptime);
        seen.names.set(key, device.reading.name || device.reading.model || device.mac);
    }
    return seen;
}

/** The devices that joined each router's networks since the last pass. */
async function watchDevices(now: number): Promise<rules.Notice[]> {
    const notices: rules.Notice[] = [];
    for (const one of await listEquipment()) {
        if (one.kind !== "routeros") continue;
        try {
            const [held, plan, choices, memory] = await Promise.all([
                readClients(one.id, { now }),
                storedPlan(one.id),
                getSetting(rules.joinsKey(one.id)).then(rules.parseChoices),
                getSetting(rules.devicesKey(one.id)).then(rules.parseMemory)
            ]);
            const networks = new Map(plan.networks.map((network) => [network.id, network]));
            const present = held.clients
                .filter((client) => client.online && !client.self)
                .map((client) => ({ mac: client.mac, networkId: client.network?.id ?? null }));
            const found = rules.newDevices(memory, present, (id) => {
                const network = id === null ? undefined : networks.get(id);
                return network !== undefined && rules.announcesJoins(choices, network);
            });
            await setSetting(rules.devicesKey(one.id), JSON.stringify(found.memory));
            notices.push(
                ...rules.groupJoined(one.id, found.joined, (id) =>
                    id === null ? null : (networks.get(id)?.name ?? null)
                )
            );
        } catch {
            // A router that did not answer is tried again at the next pass.
        }
    }
    return notices;
}

/**
 * One pass, called by the scheduler under a lease. Answers how many notices it
 * raised, for the log and the tests.
 */
export async function watchRouters(now = Date.now()): Promise<number> {
    const names = new Map((await listEquipment()).map((one) => [one.id, one.name]));
    const seen = await observe(now);
    const before = await readWatches();
    const { next, changes } = rules.stepAll(before, seen.up, now, (key) =>
        rules.inScopes(key, seen.silent)
    );
    for (const [key, address] of seen.addresses)
        if (next[key]) next[key] = { ...next[key], address };
    await setSetting(WATCH_KEY, JSON.stringify(next));
    // A history that cannot be written never keeps the alerts from going out.
    await recordLineOutages(next, [...names.keys()], now).catch((error: unknown) =>
        console.error("polaris: the line history could not be written:", error)
    );
    const boots = rules.restarts(await readBoots(), seen.uptimes, now);
    await setSetting(BOOT_KEY, JSON.stringify(boots.next));
    const notices = [
        ...rules.groupRestarts(boots.restarted, (key) => seen.names.get(key) ?? key),
        ...rules.groupChanges(changes, (key) => seen.names.get(key) ?? key),
        ...changes
            .filter(
                (change) => change.to === "down" && rules.keyOf(change.key)?.subject === "router"
            )
            .map((change) => ({
                event: "network.routerUnreachable" as const,
                routerId: rules.keyOf(change.key)!.scope,
                names: [],
                count: 1,
                downMs: null,
                networkName: null
            })),
        ...(await watchDevices(now))
    ];
    for (const notice of notices)
        await announce(notice, { routerName: names.get(notice.routerId) ?? "" });
    const found = await adoptAll(seen.lines);
    for (const one of found) await announceLines(one, names.get(one.routerId) ?? "");
    // Routers already running a plan are brought to what Polaris writes now.
    for (const routerId of seen.lines.keys())
        await refreshLines(routerId).catch(() => undefined);
    return notices.length + found.length;
}

/** Routers with two or more internet lines and no plan get one made, one at a time. */
async function adoptAll(lines: ReadonlyMap<string, number>): Promise<FoundLines[]> {
    const found: FoundLines[] = [];
    for (const [routerId, count] of lines) {
        const one = await adoptLines(routerId, count).catch(() => null);
        if (one) found.push(one);
    }
    return found;
}

/** Tells the administrators which line is primary and that they can change it. */
async function announceLines(found: FoundLines, router: string): Promise<void> {
    await notifyOperators({
        permission: "system.manage",
        event: "network.routerLinesFound",
        title: found.primary,
        body: found.backups.join(", "),
        href: EQUIPMENT_HREF,
        level: "info",
        say: (t) => ({
            title: t("routerAlerts.linesFoundTitle"),
            body: t("routerAlerts.linesFoundBody", {
                router,
                primary: found.primary,
                backups: listed(t, found.backups, found.backups.length)
            })
        }),
        metadata: { routerId: found.routerId }
    });
}

/* ------------------------------------------------------------ apply failure */

/** The same refusal on the same router is told once in this long. */
const APPLY_QUIET_MS = 10 * 60_000;
const toldApply = new Map<string, number>();
/** Refusals that came from the router or the way to it; Polaris's own checks of a draft are said only on the screen. */
const DEVICE_CODES: ReadonlySet<EquipmentRefusalCode> = new Set([
    "unreachable",
    "certificateChanged",
    "auth",
    "forbidden",
    "rejected",
    "notFound",
    "unexpected",
    "unconfirmed"
]);

/**
 * A change a router refused, told with the refusal's own words, once per
 * router and reason for a while: a person pressing Apply again is not sent the
 * same notice every time. Never throws: the screen already says it.
 */
export async function reportApplyFailure(
    routerId: string,
    code: EquipmentRefusalCode,
    now = Date.now()
): Promise<void> {
    if (!DEVICE_CODES.has(code)) return;
    const key = `${routerId}:${code}`;
    if (now - (toldApply.get(key) ?? 0) < APPLY_QUIET_MS) return;
    toldApply.set(key, now);
    try {
        const router = (await listEquipment()).find((one) => one.id === routerId)?.name ?? "";
        const recipients = await usersWithPermission("system.manage");
        await Promise.allSettled(
            recipients.map(async (userId) => {
                const t = await wordsFor(userId, "router");
                const notices = await wordsFor(userId, "notices");
                return notify({
                    userId,
                    event: "network.routerApplyFailed",
                    title: notices("routerAlerts.applyFailedTitle", { router }),
                    body: t(`equipment.errors.${code}`),
                    href: EQUIPMENT_HREF,
                    level: "warning",
                    audience: "admins",
                    metadata: { routerId, code }
                });
            })
        );
    } catch (error) {
        console.error("polaris: a router apply failure could not be announced:", error);
    }
}

/* --------------------------------------------------- per-network new-device choice */

/** The networks' own choices; a network without one follows its role. */
export async function readJoinChoices(routerId: string): Promise<Record<string, boolean>> {
    return rules.parseChoices(await getSetting(rules.joinsKey(routerId)));
}

let choosing: Promise<unknown> = Promise.resolve();

/** Turns the new-device notice on or off for one network. One change at a time. */
export function setJoinChoice(routerId: string, networkId: string, on: boolean): Promise<void> {
    const run = async () => {
        const [choices, plan] = await Promise.all([
            readJoinChoices(routerId),
            storedPlan(routerId)
        ]);
        const networks = new Set(plan.networks.map((network) => network.id));
        if (!networks.has(networkId)) throw new EquipmentRefusal("missing");
        const kept = Object.entries(choices).filter(([id]) => networks.has(id));
        await setSetting(
            rules.joinsKey(routerId),
            JSON.stringify({ ...Object.fromEntries(kept), [networkId]: on })
        );
    };
    const next = choosing.then(run, run);
    choosing = next.catch(() => undefined);
    return next;
}
