/**
 * Every router's internet lines as Router > Connectivity shows them: the state
 * the alerts pass confirmed, the share of time up and the outages. Reads what
 * the pass stored and asks no router anything.
 *
 * Server-only.
 */

import { detectedStarlinkPorts } from "@/lib/router/starlink/detect";
import { readWatches } from "./service";
import { labelDishOutages } from "@/lib/router/starlink/service";
import { starlinkPorts, type DishOutageLabel } from "@/lib/router/starlink/rules";
import { uptimeShare } from "./line-history";
import { keyOf, lineKey, routerKey } from "./rules";
import { historyOutages, HISTORY_DAYS } from "./line-store";
import { listEquipment } from "@/lib/router/equipment/service";
import { readWanPlan } from "@/lib/router/equipment/network-service";

const DAY_MS = 24 * 60 * 60_000;
/** Outages listed per line. */
const LISTED = 20;

export interface LineHistory {
    readonly port: string;
    readonly name: string;
    /** It runs through a Starlink dish. */
    readonly starlink?: boolean;
    /** `unknown`: not watched yet, or its router is not answering. */
    readonly state: "up" | "down" | "unknown";
    readonly address: string | null;
    readonly watchedFrom: number | null;
    readonly uptime: { day: number | null; week: number | null; month: number | null };
    readonly outages: { from: number; to: number | null; dish?: DishOutageLabel }[];
    /** Outages of the window beyond the ones listed. */
    readonly more: number;
}

export interface RouterLineHistory {
    readonly id: string;
    readonly name: string;
    readonly answering: boolean;
    readonly lines: LineHistory[];
}

export async function lineHistoryReport(now = Date.now()): Promise<RouterLineHistory[]> {
    const routers = (await listEquipment()).filter((one) => one.kind === "routeros");
    const [watches, rows] = await Promise.all([
        readWatches(),
        historyOutages(
            routers.map((one) => one.id),
            now
        )
    ]);
    return Promise.all(
        routers.map(async (router) => {
            const planned = await readWanPlan(router.id).then(
                (plan) => new Map(plan.lines.map((line) => [line.interface, line.name])),
                () => new Map<string, string>()
            );
            const watched = Object.keys(watches).flatMap((key) => {
                const parts = keyOf(key);
                return parts?.subject === "line" && parts.scope === router.id ? [parts.name] : [];
            });
            const answering = watches[routerKey(router.id)]?.up ?? true;
            const lines = [...new Set([...planned.keys(), ...watched])].map((port): LineHistory => {
                const watch = watches[lineKey(router.id, port)];
                const outages = rows
                    .filter((row) => row.routerId === router.id && row.line === port)
                    .map(({ from, to }) => ({ from, to }));
                // Outages kept by an earlier version reach back past the first sight.
                const starts = outages.map((one) => one.from);
                if (watch?.first !== undefined) starts.push(watch.first);
                const watchedFrom = starts.length > 0 ? Math.min(...starts) : null;
                // A router gone quiet says nothing about its lines: no figure is made up.
                const share = (days: number) =>
                    answering ? uptimeShare(outages, watchedFrom, days * DAY_MS, now) : null;
                return {
                    port,
                    name: planned.get(port) ?? port,
                    state: !watch || !answering ? "unknown" : watch.up ? "up" : "down",
                    address: watch?.address ?? null,
                    watchedFrom,
                    uptime: { day: share(1), week: share(7), month: share(HISTORY_DAYS) },
                    outages: outages.slice(0, LISTED),
                    more: Math.max(0, outages.length - LISTED)
                };
            });
            const detected = await detectedStarlinkPorts(router.id);
            const labelled = await withDish(lines, detected, now);
            return { id: router.id, name: router.name, answering, lines: labelled };
        })
    );
}

/** The lines through the dish, each outage beside what the dish recorded then. */
async function withDish(
    lines: LineHistory[],
    detected: ReadonlySet<string>,
    now: number
): Promise<LineHistory[]> {
    const ports = starlinkPorts(lines, detected);
    return Promise.all(
        lines.map(async (line) => {
            if (!ports.has(line.port)) return line;
            // A dish that cannot be read leaves the outages as they were.
            const labels = await labelDishOutages(line.outages, now).catch(() => []);
            return {
                ...line,
                starlink: true,
                outages: line.outages.map((one, index) => {
                    const dish = labels[index];
                    return dish ? { ...one, dish } : one;
                })
            };
        })
    );
}
