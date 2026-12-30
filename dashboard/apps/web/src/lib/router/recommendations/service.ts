/**
 * The Router app's recommendations: scanned in the background, kept per device,
 * carried out through the same confirm-or-revert window as any other change.
 *
 * Server-only.
 */

import { z } from "zod";
import * as st from "./state";
import { fixOps } from "./fixes";
import * as equipment from "../equipment/service";
import { usersWithPermission } from "@polaris/auth";
import * as system from "../equipment/system-service";
import { notify } from "@/lib/notifications/dispatch";
import type { Transport } from "../equipment/transport";
import { openText } from "@/lib/tls/managed-certificates";
import { wordsFor } from "@/lib/notifications/notice-words";
import { getSetting, setSetting } from "@/lib/setting-store";
import { detectController, detectRouter, type RouterFacts } from "./detect";
import { RECOMMENDATION_CODES, SNOOZE_DAYS, type Recommendation } from "./types";
import { applyOps, holdingRouter, keepCopy } from "../equipment/network-service";
import { fetchStatus, type RosRecord, type RouterOs } from "../equipment/routeros";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** A router is looked at this often; the job asks every hour whose turn it is. */
export const SCAN_EVERY_MS = 6 * HOUR;
/** How often the router is asked to ask MikroTik for a newer release. */
const UPDATE_CHECK_EVERY_MS = DAY;
/** "Check now" pressed again sooner than this keeps what was just found. */
const RESCAN_FLOOR_MS = 30_000;

export interface RouterRecommendations {
    readonly routerId: string;
    readonly routerName: string;
    readonly scannedAt: number | null;
    readonly items: readonly Recommendation[];
    readonly dismissed: readonly Recommendation[];
}

let writing: Promise<unknown> = Promise.resolve();

/** One change to a kept state at a time: a scan never overwrites a dismissal. */
function update<T>(id: string, change: (state: st.State) => { next: st.State; out: T }): Promise<T> {
    const run = async () => {
        const key = equipment.recommendationsKey(id);
        const { next, out } = change(st.parseState(await getSetting(key)));
        await setSetting(key, JSON.stringify(next));
        return out;
    };
    const next = writing.then(run, run);
    writing = next.catch(() => undefined);
    return next;
}

const readState = async (id: string) =>
    st.parseState(await getSetting(equipment.recommendationsKey(id)));

/** A menu a router may not have (an optional package, an old version): no answer is no finding. */
const one = (router: RouterOs, menu: string) => router.one(menu).catch(() => null);
const many = (router: RouterOs, menu: string) => router.list(menu).catch(() => [] as RosRecord[]);

export async function readFacts(router: RouterOs, own: RouterFacts["own"]): Promise<RouterFacts> {
    // The reads a router must answer, so one that is down fails the scan.
    const [status, resource] = await Promise.all([
        fetchStatus(router),
        router.one("/system/resource")
    ]);
    const [update, board, users, services, filter, members, nat] = await Promise.all([
        one(router, "/system/package/update"),
        one(router, "/system/routerboard"),
        many(router, "/user"),
        many(router, "/ip/service"),
        router.list("/ip/firewall/filter").catch(() => null),
        many(router, "/interface/list/member"),
        many(router, "/ip/firewall/nat")
    ]);
    const [dns, upnp, proxy, socks, ntp, clock] = await Promise.all([
        one(router, "/ip/dns"),
        one(router, "/ip/upnp"),
        one(router, "/ip/proxy"),
        one(router, "/ip/socks"),
        one(router, "/system/ntp/client"),
        one(router, "/system/clock")
    ]);
    const readAt = Date.now();
    const [files, wifi, wifiSecurity, wireless, wirelessProfiles] = await Promise.all([
        router.list("/file", [".id", "name"]).catch(() => null),
        many(router, "/interface/wifi"),
        many(router, "/interface/wifi/security"),
        many(router, "/interface/wireless"),
        many(router, "/interface/wireless/security-profiles")
    ]);
    return {
        status,
        own,
        resource,
        update,
        board,
        users,
        services,
        filter,
        members,
        nat,
        dns,
        upnp,
        proxy,
        socks,
        ntp,
        clock,
        files,
        wifi,
        wifiSecurity,
        wireless,
        wirelessProfiles,
        readAt
    };
}

async function routerWithFacts(routerId: string, transport?: Transport) {
    const stored = await equipment.findRouter(routerId);
    const router = equipment.routerOf(stored, transport);
    const own = { name: stored.username, emptyPassword: openText(stored.sealedPassword) === "" };
    return { stored, router, facts: () => readFacts(router, own) };
}

async function announce(
    routerId: string,
    routerName: string,
    news: readonly Recommendation[]
): Promise<void> {
    const recipients = await usersWithPermission("system.manage");
    await Promise.allSettled(
        recipients.map(async (userId) => {
            const t = await wordsFor(userId, "router");
            return notify({
                userId,
                event: "network.routerRecommendation",
                title: t("recommendations.noticeTitle", { router: routerName, count: news.length }),
                body: news
                    .map((one) => t(`recommendations.items.${one.code}.title`))
                    .join(". "),
                href: "/router",
                level: "warning",
                audience: "admins",
                metadata: { routerId }
            });
        })
    );
}

/**
 * Looks at one device and keeps what was found. Throws when it does not answer,
 * leaving what was found before as it was.
 */
export async function scanDevice(
    id: string,
    now = Date.now(),
    transport?: Transport
): Promise<void> {
    const stored = await equipment.findEquipment(id);
    let items: Recommendation[] = [];
    let checkedUpdateAt: number | null = null;
    if (stored.kind === "routeros") {
        const { router, facts } = await routerWithFacts(id, transport);
        if (now - (await readState(id)).checkedUpdateAt >= UPDATE_CHECK_EVERY_MS) {
            // Without it the router only knows of releases somebody asked about.
            await router
                .command("/system/package/update/check-for-updates", {})
                .catch(() => undefined);
            checkedUpdateAt = now;
        }
        items = detectRouter(await facts());
    } else {
        const reading = await equipment.readEquipment(id, transport);
        if (!reading.ok) throw new equipment.EquipmentRefusal(reading.code, reading.detail);
        if (reading.reading.kind === "unifi") items = detectController(reading.reading.status);
    }
    const news = await update(id, (state) => {
        const scanned = st.afterScan(state, items, now);
        return {
            next:
                checkedUpdateAt === null ? scanned.next : { ...scanned.next, checkedUpdateAt },
            out: scanned.news
        };
    });
    if (news.length > 0) await announce(id, stored.name, news);
}

/** The background pass: every device whose turn has come, one at a time. */
export async function scanDueRouters(now = Date.now(), transport?: Transport): Promise<number> {
    let scanned = 0;
    for (const device of await equipment.listEquipment()) {
        const state = await readState(device.id);
        if (state.scannedAt !== null && now - state.scannedAt < SCAN_EVERY_MS) continue;
        try {
            await scanDevice(device.id, now, transport);
            scanned += 1;
        } catch {
            // A device that does not answer is the alerts' news; it is tried next hour.
        }
    }
    return scanned;
}

/** What the screen shows: what the last scan found, without asking any router. */
export async function listRecommendations(now = Date.now()): Promise<RouterRecommendations[]> {
    return Promise.all(
        (await equipment.listEquipment()).map(async (device) => {
            const state = await readState(device.id);
            return {
                routerId: device.id,
                routerName: device.name,
                scannedAt: state.scannedAt,
                items: state.items.filter((one) => !st.hidden(state, one.id, now)),
                dismissed: state.items.filter((one) => st.hidden(state, one.id, now))
            };
        })
    );
}

/** "Check now", and the first look at a router nothing has scanned yet. */
export async function rescan(id: string, now = Date.now(), transport?: Transport): Promise<void> {
    const { scannedAt } = await readState(id);
    if (scannedAt !== null && now - scannedAt < RESCAN_FLOOR_MS) return;
    await scanDevice(id, now, transport);
}

export const dismissSchema = z.object({
    routerId: z.string().uuid(),
    id: z.string().min(1).max(200),
    /** Days to put it off; null hides it for good; 0 brings it back. */
    days: z.union([z.literal(SNOOZE_DAYS[0]), z.literal(SNOOZE_DAYS[1]), z.literal(0), z.null()])
});

export async function dismiss(input: unknown, now = Date.now()): Promise<void> {
    const { routerId, id, days } = dismissSchema.parse(input);
    await equipment.findEquipment(routerId);
    await update(routerId, (state) => {
        if (!state.items.some((one) => one.id === id)) return { next: state, out: undefined };
        const dismissed = { ...state.dismissed };
        if (days === 0) delete dismissed[id];
        else dismissed[id] = days === null ? null : now + days * DAY;
        return { next: { ...state, dismissed }, out: undefined };
    });
}

export const fixSchema = z.object({
    routerId: z.string().uuid(),
    code: z.enum(RECOMMENDATION_CODES)
});

/**
 * Carries out one recommendation. The router is read again first, so what is
 * written fits it as it is now, and a change that loses the router is undone by
 * the router itself.
 */
export async function applyFix(input: unknown, transport?: Transport): Promise<void> {
    const { routerId, code } = fixSchema.parse(input);
    if (code === "routerosUpdate" || code === "firmwareUpdate") {
        // Asked again, so a stale recommendation never restarts the router for nothing.
        const found = await system.readUpdate(routerId, transport);
        // Both restart the router, so there is nothing to read back afterwards.
        if (code === "routerosUpdate" && found.available)
            await holdingRouter(routerId, () => system.installUpdate(routerId, transport));
        if (code === "firmwareUpdate" && found.firmware.available)
            await holdingRouter(routerId, () => system.upgradeFirmware(routerId, transport));
        return;
    }
    if (code === "noBackup") {
        await system.createBackup({ routerId, kind: "backup" }, transport);
    } else {
        const { stored, router, facts } = await routerWithFacts(routerId, transport);
        await holdingRouter(routerId, async () => {
            const ops = fixOps(code, await facts());
            if (ops.length === 0) return;
            await keepCopy(router);
            // A new connection: one kept open would not notice it had been shut out.
            await applyOps(router, ops, () => equipment.routerOf(stored, transport, true));
        });
    }
    await scanDevice(routerId, Date.now(), transport).catch(() => undefined);
}
