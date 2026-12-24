/**
 * Polaris measuring itself: the tracker its own screens load.
 *
 * The Polaris site is a project like any other in Analytics - the same switch,
 * options and grants - and the dashboard simply loads `/analytics.js` from its own
 * origin with that site's key, so nobody pastes anything. It is on from the first
 * boot (the record is created here when missing) and an administrator switches it
 * off, or changes what it collects, in Analytics.
 *
 * The first time this runs on an install the record is switched on once, and that
 * is remembered, so an install that already had the record (created off by the edge
 * log) starts collecting too, while a later "off" is the administrator's choice and
 * is never undone.
 *
 * Whatever the site's options, the screens in `PRIVATE_PATHS` are never recorded for
 * heatmaps or replay: the script is told the list and the server checks it again.
 */

import { randomBytes } from "node:crypto";
import { prisma } from "@polaris/db";
import { getSetting, setSetting } from "@/lib/setting-store";

/** Screens whose content must never reach a heatmap or a recording. */
export const PRIVATE_PATHS: readonly string[] = [
    "/vault",
    "/chat",
    "/mail",
    "/polar",
    "/account",
    "/oauth",
    "/app-lock",
    "/continue",
    "/login",
    "/sign-in",
    "/sign-up",
    "/register",
    "/reset-password",
    "/forgot-password"
];

/** Whether a page address (path, optionally with a query) is one of the private screens. */
export function isPrivatePath(address: string): boolean {
    const path = (address.split(/[?#]/)[0] ?? "").toLowerCase();
    return PRIVATE_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

const SEEDED_KEY = "analytics.ownTracker.seeded";
const TTL_MS = 30_000;

let cached: { at: number; key: string | null } | null = null;

/** Forget the held answer, after the site was switched or its key changed here. */
export function forgetOwnTracker(): void {
    cached = null;
}

async function dashboardHostnames(): Promise<string[]> {
    const { dashboardHosts } = await import("@/lib/domain-edge");
    return (await dashboardHosts().catch(() => [] as string[])).map((host) => host.toLowerCase());
}

/**
 * The Polaris site's record, created when missing and switched on the first time.
 * A concurrent creation by another request is read back instead of failing.
 */
async function polarisSite(): Promise<{ publicKey: string; trackerEnabled: boolean; id: string }> {
    const where = { scopeType_scopeId: { scopeType: "polaris", scopeId: "" } };
    const select = { id: true, publicKey: true, trackerEnabled: true } as const;
    let row = await prisma.analyticsSite.findUnique({ where, select });
    if (!row) {
        try {
            row = await prisma.analyticsSite.create({
                data: {
                    scopeType: "polaris",
                    scopeId: "",
                    name: "Polaris",
                    hostnames: JSON.stringify((await dashboardHostnames()).sort()),
                    publicKey: randomBytes(16).toString("hex"),
                    trackerEnabled: true
                },
                select
            });
        } catch {
            row = await prisma.analyticsSite.findUnique({ where, select });
        }
    }
    if (!row) throw new Error("the Polaris analytics site could not be read");
    if (!(await getSetting(SEEDED_KEY))) {
        if (!row.trackerEnabled) {
            await prisma.analyticsSite.update({ where: { id: row.id }, data: { trackerEnabled: true } });
            row = { ...row, trackerEnabled: true };
        }
        await setSetting(SEEDED_KEY, "1");
    }
    return row;
}

/** The key the dashboard's own pages load the tracker with, or null while it is off. */
export async function ownTrackerKey(now = Date.now()): Promise<string | null> {
    if (cached && now - cached.at < TTL_MS) return cached.key;
    const site = await polarisSite();
    cached = { at: now, key: site.trackerEnabled ? site.publicKey : null };
    return cached.key;
}
