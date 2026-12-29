/**
 * The filter being down, as the routers saw it. Each router watches the filter
 * and stops sending devices to it by itself, with Polaris stopped or not; this
 * reads what it did, tells the administrators once when it lasts, and again when
 * filtering is back. Run by the `dns-blocker-bypass` job.
 *
 * It also keeps the routers' rules current, and takes them off when the filter is
 * turned off, so devices are not left asking a server that is gone first.
 */

import { z } from "zod";
import * as blocker from "./service";
import { notifyOperators } from "@/lib/notifications/operators";
import { resolveCondition } from "@/lib/notification-service";
import { listEquipment } from "@/lib/router/equipment/service";
import { holdingRouter } from "@/lib/router/equipment/network-service";
import {
    readFilterState,
    refreshFilterRules,
    setForceDns
} from "@/lib/router/equipment/ros-ip-service";

/** Shorter outages, such as an update restarting the filter, are not announced. */
export const ANNOUNCE_AFTER_MS = 2 * 60_000;

const bypassSchema = z.record(z.string(), z.object({ since: z.string(), told: z.boolean() }));

export type BypassRecords = z.infer<typeof bypassSchema>;

interface Router {
    readonly id: string;
    readonly name: string;
}

export interface BypassSteps {
    /** Null without the app installed: nothing to watch. */
    readonly read: () => Promise<unknown>;
    readonly write: (records: BypassRecords) => Promise<void>;
    /** The filter is turned on. */
    readonly on: () => Promise<boolean>;
    readonly routers: () => Promise<Router[]>;
    readonly state: (routerId: string) => ReturnType<typeof readFilterState>;
    readonly refresh: (routerId: string) => Promise<void>;
    readonly remove: (routerId: string) => Promise<void>;
    readonly announce: (kind: "down" | "back", router: Router) => Promise<void>;
    readonly now: () => number;
}

/** When the router's watch went down; now when its times cannot be read. */
const downSince = (now: number, downForMs: number | null) =>
    new Date(now - (downForMs ?? 0)).toISOString();

export async function watchFilterBypass(steps: BypassSteps = defaultSteps()): Promise<void> {
    const stored = await steps.read();
    if (stored === null) return;
    const before = bypassSchema.safeParse(stored).data ?? {};
    const on = await steps.on();
    const after: BypassRecords = {};
    for (const router of await steps.routers()) {
        const last = before[router.id];
        try {
            const { forced, watch } = await steps.state(router.id);
            if (!on) {
                if (forced || watch) await steps.remove(router.id);
                continue;
            }
            if (!forced) continue;
            await steps.refresh(router.id);
            if (!watch) {
                if (last) after[router.id] = last;
                continue;
            }
            if (!watch.down) {
                if (last?.told) await steps.announce("back", router);
                continue;
            }
            const since = last?.since ?? downSince(steps.now(), watch.downForMs);
            let told = last?.told ?? false;
            if (!told && steps.now() - Date.parse(since) >= ANNOUNCE_AFTER_MS) {
                await steps.announce("down", router);
                told = true;
            }
            after[router.id] = { since, told };
        } catch (error) {
            // A router that does not answer keeps what was last known about it.
            if (last) after[router.id] = last;
            console.error("polaris: a router's watch on the filter could not be followed:", error);
        }
    }
    if (JSON.stringify(after) !== JSON.stringify(before)) await steps.write(after);
}

/** The routers sending devices to the filter, read now; `since` while bypassing.
 *  A router that does not answer is left out. */
export async function readBypassState(
    steps: BypassSteps = defaultSteps()
): Promise<{ id: string; name: string; since: string | null }[]> {
    const stored = bypassSchema.safeParse(await steps.read()).data ?? {};
    const read = await Promise.all(
        (await steps.routers()).map(async ({ id, name }) => {
            const state = await steps.state(id).catch(() => null);
            if (!state?.forced || !state.watch) return null;
            const since = state.watch.down
                ? (stored[id]?.since ?? downSince(steps.now(), state.watch.downForMs))
                : null;
            return { id, name, since };
        })
    );
    return read.filter((one) => one !== null);
}

const conditionKey = (routerId: string) => `network.filterBypassed:${routerId}`;

async function announce(kind: "down" | "back", router: Router): Promise<void> {
    if (kind === "back") await resolveCondition(conditionKey(router.id));
    await notifyOperators({
        permission: "system.manage",
        event: "network.filterBypassed",
        title: router.name,
        body: router.name,
        href: "/router/filter",
        level: kind === "down" ? "warning" : "info",
        say: (t) => ({
            title: t(`filterBypass.${kind}Title`),
            body: t(`filterBypass.${kind}Body`, { router: router.name })
        }),
        metadata: { routerId: router.id },
        ...(kind === "down" ? { condition: conditionKey(router.id) } : {})
    });
}

function defaultSteps(): BypassSteps {
    return {
        read: blocker.readStoredBypass,
        write: blocker.writeStoredBypass,
        on: async () => (await blocker.engineRow()) !== null,
        routers: async () =>
            (await listEquipment())
                .filter((one) => one.kind === "routeros")
                .map(({ id, name }) => ({ id, name })),
        state: (routerId) => readFilterState(routerId),
        refresh: (routerId) =>
            holdingRouter(routerId, async () => {
                await refreshFilterRules(routerId);
            }),
        remove: (routerId) =>
            holdingRouter(routerId, async () => {
                await setForceDns({ routerId, target: "filter", enabled: false, networkIds: [] });
            }),
        announce,
        now: Date.now
    };
}
