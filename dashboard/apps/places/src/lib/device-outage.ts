/**
 * Whether the devices are still there.
 *
 * The camera pass (`reachability.ts`) for everything else in a house: a device
 * that has not answered for longer than the grace is said once to whoever the
 * house belongs to, and once more when it has been back long enough to believe
 * it. Everything that went quiet at one place in the same pass is one notice.
 *
 * Both waits are hysteresis: a device dropping on and off never restarts an
 * outage that was reported, and never reports one it was not quiet for.
 *
 * Server-only. Run from the scheduler, and safe to re-run.
 */

import { mayAt } from "./limit";
import { placesTFor } from "./i18n";
import { prisma } from "@polaris/db";
import { isMuted } from "@polaris/core";
import { host } from "@polaris/app-host";
import * as accounts from "./device-accounts";
import { retireSuperseded } from "./device-handover";
import { accountHolds } from "./account-holds";

/** The notification it rings as (declared in the app's manifest). */
export const DEVICE_OFFLINE_EVENT = "places.device-offline";

/** How long a device has to be quiet before anybody is told. */
export const DEVICE_OFFLINE_GRACE_MS = 10 * 60 * 1000;
/** How long it has to keep answering before it is said to be back. */
export const DEVICE_BACK_AFTER_MS = 5 * 60 * 1000;
/** How old an account's last read may be before this pass reads it again. */
const STALE_AFTER_MS = 5 * 60 * 1000;
/** The names a notice lists before it counts the rest. */
const NAMES_SHOWN = 5;

interface Watched {
    readonly id: string;
    readonly name: string;
    readonly placeId: string | null;
    readonly offlineSince: Date | null;
}

/** Read the accounts nobody has read lately, then say what changed. */
export async function sweepDeviceAvailability(now = new Date()): Promise<void> {
    const installs = await prisma.placeDeviceAccount.findMany({
        distinct: ["installedAppId"],
        select: { installedAppId: true }
    });
    for (const { installedAppId } of installs) {
        try {
            await readStale(installedAppId, now);
        } catch (error) {
            console.error("places: the devices could not be read:", error);
        }
        try {
            await retireSuperseded(installedAppId);
            await checkDevices(installedAppId, now);
        } catch (error) {
            console.error("places: the devices' availability could not be checked:", error);
        }
    }
}

async function readStale(installedAppId: string, now: Date): Promise<void> {
    const stale = await prisma.placeDeviceAccount.findMany({
        where: {
            installedAppId,
            // A refused one is not asked again here: its own notice covers it.
            status: { in: ["ok", "unreachable"] },
            OR: [
                { lastSyncedAt: null },
                { lastSyncedAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) } }
            ]
        },
        select: { id: true }
    });
    const due = stale
        .map((account) => account.id)
        .filter((id) => (accountHolds().get(id) ?? 0) <= now.getTime());
    if (due.length === 0) return;
    const devices = await import("./devices");
    await devices.syncDevices(installedAppId, { probe: false, only: due });
}

export async function checkDevices(installedAppId: string, now = new Date()): Promise<void> {
    const connected = await prisma.placeDeviceAccount.findMany({
        where: { installedAppId },
        select: { id: true, status: true, connection: true }
    });
    // A television that stops answering has been switched off.
    const silent = connected
        .filter((account) => accounts.silentWhenOff(account.connection))
        .map((account) => account.id);
    const unreachable = connected
        .filter((account) => account.status === "unreachable")
        .map((account) => account.id);
    const rows = await prisma.placeDevice.findMany({
        where: {
            installedAppId,
            goneAt: null,
            OR: [
                { online: false },
                { offlineSince: { not: null } },
                { accountId: { in: unreachable } }
            ]
        },
        select: {
            id: true,
            name: true,
            placeId: true,
            accountId: true,
            online: true,
            offlineSince: true,
            offlineReportedAt: true,
            backSince: true
        }
    });

    const due: Watched[] = [];
    const waiting: Watched[] = [];
    const back: Watched[] = [];
    for (const row of rows) {
        if (row.accountId && silent.includes(row.accountId)) continue;
        const quiet =
            !row.online || (row.accountId !== null && unreachable.includes(row.accountId));
        if (!quiet) {
            if (!row.offlineReportedAt) {
                await update(row.id, { offlineSince: null, backSince: null });
            } else if (!row.backSince) {
                await update(row.id, { backSince: now });
            } else if (now.getTime() - row.backSince.getTime() >= DEVICE_BACK_AFTER_MS) {
                back.push(row);
            }
            continue;
        }
        if (!row.offlineSince || row.backSince)
            await update(row.id, { offlineSince: row.offlineSince ?? now, backSince: null });
        if (row.offlineReportedAt || !row.offlineSince) continue;
        const long = now.getTime() - row.offlineSince.getTime() >= DEVICE_OFFLINE_GRACE_MS;
        (long ? due : waiting).push(row);
    }
    if (due.length === 0 && back.length === 0) return;

    const install = await prisma.installedApp.findFirst({
        where: { id: installedAppId },
        select: { ownerId: true }
    });
    if (!install) return;

    const places = new Map(
        (
            await prisma.place.findMany({
                where: { installedAppId },
                select: { id: true, name: true }
            })
        ).map((place) => [place.id, place.name])
    );
    for (const [placeId, group] of byPlace(due)) {
        if (!(await mayAt(install.ownerId, "view", { place: placeId }))) continue;
        const total = await prisma.placeDevice.count({
            where: { installedAppId, goneAt: null, placeId, accountId: { notIn: silent } }
        });
        const alsoQuiet = waiting.filter((row) => row.placeId === placeId);
        // The whole place at once is one fact: those still inside the grace
        // are part of it rather than a second notice a minute later.
        const every = total > 1 && group.length + alsoQuiet.length >= total;
        const said = await claim(every ? [...group, ...alsoQuiet] : group, now);
        await tell(install.ownerId, "quiet", said, places.get(placeId ?? "") ?? "", every);
    }
    for (const [placeId, group] of byPlace(back)) {
        if (!(await mayAt(install.ownerId, "view", { place: placeId }))) continue;
        const returned: Watched[] = [];
        for (const row of group) {
            const cleared = await prisma.placeDevice.updateMany({
                where: { id: row.id, offlineReportedAt: { not: null } },
                data: { offlineSince: null, offlineReportedAt: null, backSince: null }
            });
            if (cleared.count > 0) returned.push(row);
        }
        await tell(install.ownerId, "back", returned, places.get(placeId ?? "") ?? "", false);
    }
}

async function update(
    id: string,
    data: { offlineSince?: Date | null; backSince?: Date | null }
): Promise<void> {
    await prisma.placeDevice.updateMany({ where: { id }, data });
}

/** Mark as reported, keeping only the ones this pass was the first to mark. */
async function claim(rows: readonly Watched[], now: Date): Promise<Watched[]> {
    const mine: Watched[] = [];
    for (const row of rows) {
        const claimed = await prisma.placeDevice.updateMany({
            where: { id: row.id, offlineReportedAt: null },
            data: { offlineReportedAt: now }
        });
        if (claimed.count > 0) mine.push(row);
    }
    return mine;
}

function byPlace(rows: readonly Watched[]): Map<string | null, Watched[]> {
    const groups = new Map<string | null, Watched[]>();
    for (const row of rows) groups.set(row.placeId, [...(groups.get(row.placeId) ?? []), row]);
    return groups;
}

async function tell(
    ownerId: string,
    kind: "quiet" | "back",
    rows: readonly Watched[],
    place: string,
    every: boolean
): Promise<void> {
    const [first] = rows;
    if (!first) return;
    if (isMuted(await host.notificationsPreferences.ruleFor(ownerId, DEVICE_OFFLINE_EVENT))) return;
    const t = await placesTFor(ownerId);
    const shown = rows.slice(0, NAMES_SHOWN).map((row) => row.name);
    const rest = rows.length - shown.length;
    const names = [
        shown.join(", "),
        ...(rest > 0 ? [t("deviceOutage.more", { count: rest })] : [])
    ].join(" ");
    const values = {
        place,
        hasPlace: place ? "yes" : "no",
        device: first.name,
        count: rows.length
    };
    const title =
        kind === "back"
            ? t(rows.length > 1 ? "deviceOutage.backMany" : "deviceOutage.back", values)
            : every && place
              ? t("deviceOutage.every", values)
              : t(rows.length > 1 ? "deviceOutage.many" : "deviceOutage.one", values);
    await host.notificationsDispatch.notify({
        userId: ownerId,
        event: DEVICE_OFFLINE_EVENT,
        title,
        body: kind === "back" ? names : t("deviceOutage.notAnswering", { names }),
        href: "/places/devices",
        dedupKey: `${DEVICE_OFFLINE_EVENT}:${kind}:${first.id}:${first.offlineSince?.getTime() ?? 0}`
    });
}
