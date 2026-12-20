/**
 * Keeping the machine's disk from filling with things nobody wrote.
 *
 * A container store grows on its own. Every build leaves its cache, every pull
 * leaves the layers of the version it replaced, and neither is ever asked for
 * again - so a machine that is only ever deployed to walks up to full over
 * months and then refuses the next deploy. It refuses it, moreover, with a
 * sentence about a rename that no reader would connect to disk space.
 *
 * There has been a button for this for a while, and a button is the wrong shape
 * for it. Somebody has to know the screen exists, know to look before it
 * matters, and be the one holding the phone the evening it does. That is not
 * housekeeping, that is a chore with a deadline nobody is told about. A machine
 * that looks after itself is the only version of this that survives a year.
 *
 * So Polaris does it: on a timer, and again the moment a deploy is refused for
 * room. What it hands back is build cache and layers no tag points at, both of
 * which come back on the next build or pull at the cost of time.
 *
 * What it will never touch is volumes. They are usually the largest thing on the
 * disk and every byte of them is somebody's save file, database or upload, and
 * no timer gets to decide which of those are spare. (The one exception is its own
 * job with its own switch: `leftover-volumes`, for the data of apps that were
 * deleted a week ago and nothing has used since.) That line is drawn in the
 * daemon's own allowlist as well as here. It also means the sweep can genuinely
 * fail to help - a disk full of volumes stays full - and the honest answer then
 * is to say so to the person who can decide, rather than to keep pruning nothing
 * every six hours in silence.
 *
 * Server-only. Safe to re-run.
 */

import { hostVolumes } from "./host-volumes";
import { prisma, VISIBLE_USER } from "@polaris/db";

import { notify } from "@/lib/notifications/dispatch";
import { getSetting, setSetting } from "@/lib/setting-store";
import { diskFullness, localDisk } from "@/lib/deploy/local-disk";
import { hostSpace, reclaimHostSpace, reclaimSupersededImages } from "@/lib/deploy/host-space";
import { ImageStoreBusy, LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import {
    reclaimServerSpace,
    serverDiskFullness,
    serversWithDeployments
} from "@/lib/deploy/server-space";
import { wordsFor } from "@/lib/notifications/notice-words";

/** What was last reported, so a disk that is tight for a month is one message
 *  rather than a hundred and twenty. */
const KEY = "deploy.hostSpaceWarning";

/**
 * How full the disk has to be before anything is handed back.
 *
 * Not zero, deliberately. Cache that is still there is cache the next build
 * reuses, and a machine with room to spare is faster for keeping it - pruning a
 * half-empty disk every six hours buys nothing and costs every build after it.
 * Eighty-five per cent is where the room left stops covering the images a
 * deployment actually pulls.
 */
const HIGH_WATER = 0.85;

/**
 * And where handing it back has not been enough.
 *
 * Above this after a sweep, what is left is not cache - it is volumes, footage,
 * backups, somebody's data - and the only thing that helps is a person deciding
 * what goes. That is worth interrupting them for, because the next thing that
 * happens is a deploy or a recording failing.
 */
const STILL_TIGHT = 0.9;

/** Below this there is nothing worth the call, whatever the disk says. */
const WORTH_RECLAIMING = 256 * 1024 * 1024;

/** What one pass did. */
export interface HousekeepingSweep {
    /** How full the disk was before, 0 to 1, or null where it cannot be read. */
    readonly before: number | null;
    readonly after: number | null;
    /** Bytes the daemon actually handed back. */
    readonly freed: number;
    /** Whether it did anything at all. */
    readonly reclaimed: boolean;
}

/**
 * Whether this disk is tight enough to be worth handing room back, and there is
 * room to hand back.
 *
 * Both halves matter and they fail differently: a full disk with nothing loose
 * on it is a person's problem, and a disk with room to spare does not need its
 * build cache thrown away to prove a point.
 */
export function shouldReclaim(
    fullness: number | null,
    reclaimable: number | null,
    highWater: number = HIGH_WATER
): boolean {
    if (fullness === null || fullness < highWater) return false;
    return (reclaimable ?? 0) >= WORTH_RECLAIMING;
}

/**
 * Hand back what nothing is using, if the disk is tight enough to want it.
 *
 * Reads the disk again afterwards rather than trusting the estimate: what a
 * prune removes is decided when it runs, and the number worth acting on is the
 * one the filesystem reports once it has.
 */
export async function sweepHostSpace(): Promise<HousekeepingSweep> {
    // A look at the volumes on every sweep, so "unused for" keeps counting with
    // nobody on the storage screen: reading them is what notes them.
    await hostVolumes().catch(() => null);
    // What an update or a redeploy replaced goes on every pass, full disk or not:
    // no pull or build ever asks for an untagged image again.
    const superseded = await reclaimSupersededImages().catch(() => null);
    const disk = await localDisk();
    const before = disk ? diskFullness(disk) : null;

    const store = await hostSpace();
    if (!shouldReclaim(before, store?.reclaimable ?? null)) {
        // Still worth saying something when the disk is tight and there was
        // nothing to take: that is the case a person has to settle, and it is
        // exactly the one that would otherwise pass in silence every six hours.
        if (before !== null && before >= STILL_TIGHT) await warn(before, 0);
        else await clearWarning();
        return { before, after: before, freed: superseded ?? 0, reclaimed: (superseded ?? 0) > 0 };
    }

    // Skipped, not queued, while a deploy is fetching or building here: that
    // deploy tidies up when it finishes, and the next sweep is six hours away
    // rather than never. Nothing is reported, because nothing was decided.
    //
    // The build cache a recent deploy made is kept on the first pass: it is what
    // makes the next deploy of that project a warm build rather than a cold one.
    // Only when that was not enough to bring the disk under the line does the
    // second pass take the rest of it, the way the sweep always did.
    let freed: number;
    let after: number | null;
    try {
        freed = (superseded ?? 0) + ((await reclaimHostSpace({ whenIdle: true, keepRecentBuilds: true })) ?? 0);
        const settled = await localDisk();
        after = settled ? diskFullness(settled) : before;
    } catch (error) {
        if (error instanceof ImageStoreBusy)
            return { before, after: before, freed: 0, reclaimed: false };
        throw error;
    }
    if (after !== null && after >= HIGH_WATER) {
        // A deploy that started between the two passes keeps what is left: the
        // first pass already counts, and the next sweep can take the rest.
        const more = await reclaimHostSpace({ whenIdle: true }).catch((error: unknown) => {
            if (error instanceof ImageStoreBusy) return 0;
            throw error;
        });
        freed += more ?? 0;
        const emptied = await localDisk();
        after = emptied ? diskFullness(emptied) : after;
    }

    if (after !== null && after >= STILL_TIGHT) await warn(after, freed);
    else await clearWarning();
    return { before, after, freed, reclaimed: true };
}

/**
 * The same pass over every server Polaris deploys to.
 *
 * Added late, and that is the bug it fixes: the sweep above has only ever looked
 * at the box Polaris runs on, because every call it makes goes to the local
 * daemon. A machine somebody enrolled and deploys to was pruned by nothing -
 * not on a timer, and not even when a deploy to it failed for room, because the
 * SSH ports had no way to prune either. So it filled, quietly, over releases,
 * and then refused a pull with a message about a rename in a content store.
 *
 * One server failing does not stop the others: a machine that is off, or that
 * will not prune, is not a reason for the rest to go another six hours.
 *
 * Returns what each machine gave back, for the screen and for the log.
 */
export async function sweepServerSpace(): Promise<{ id: string; name: string; freed: number }[]> {
    const servers = await serversWithDeployments();
    const swept: { id: string; name: string; freed: number }[] = [];
    for (const server of servers) {
        const fullness = await serverDiskFullness(server.id);
        // Null is "could not ask", never "there is room". A machine that is down
        // is not a machine with a healthy disk, and pruning is not what fixes it.
        if (fullness === null || fullness < HIGH_WATER) continue;
        const freed = await reclaimServerSpace(server.id, { whenIdle: true }).catch(
            (error: unknown) => {
                if (error instanceof ImageStoreBusy) return 0;
                throw error;
            }
        );
        swept.push({ id: server.id, name: server.name, freed: freed ?? 0 });
    }
    return swept;
}

/**
 * Free room because a deploy has just been refused for the want of it, and say
 * whether that is worth trying again.
 *
 * The one moment where pruning is unambiguously right whatever the disk says:
 * something has already failed, and every byte of build cache on the machine is
 * worth less than the deploy that cannot land. Reported back rather than
 * retried here, so the caller decides - a second attempt belongs to whoever owns
 * the deploy, not to a housekeeping module.
 */
export async function reclaimForDeploy(): Promise<{ freed: number; worthRetrying: boolean }> {
    const freed = (await reclaimHostSpace()) ?? 0;
    return { freed, worthRetrying: freed > 0 };
}

/**
 * Tell the administrators the machine is out of room and Polaris has done what
 * it can.
 *
 * Every administrator rather than one person: this is the deployment's problem
 * and whoever opens the dashboard first should see it, which is the same rule
 * the router advice follows.
 *
 * Once it reaches here nothing automatic will help - what is left is data
 * somebody put there - so it is marked as needing a person. Said once per state
 * rather than once per pass: a disk that stays at ninety-one per cent for a
 * month is one message, and it is said again only when it gets worse or clears.
 */
async function warn(fullness: number, freed: number): Promise<void> {
    try {
        // Banded, so drifting between 90.4% and 90.6% is not news, and crossing
        // into the next five points is.
        const band = `tight:${Math.floor(fullness * 20)}`;
        if ((await getSetting(KEY)) === band) return;

        const admins = await prisma.user
            .findMany({ where: { isAdmin: true, ...VISIBLE_USER }, select: { id: true } })
            .catch(() => []);
        const sent = await Promise.allSettled(
            admins.map(async (admin) => {
                const t = await wordsFor(admin.id, "notices");
                return notify({
                    userId: admin.id,
                    event: "server.space",
                    title: t("disk.fullTitle", { percent: Math.round(fullness * 100) }),
                    body: freed > 0 ? t("disk.freedBody") : t("disk.nothingFreedBody"),
                    audience: "admins",
                    actionRequired: true,
                    href: `/apps/servers/${LOCAL_MACHINE}`,
                    vouch: true
                });
            })
        );
        // Written last, and only once the alert is out. The other way round - the
        // order this was in - a dispatch that failed still marked the band as
        // reported, so the one message that says a disk needs a person was lost
        // until the disk got five points worse.
        //
        // Settled rather than all, and recorded when anybody at all was told: one
        // administrator whose dispatch keeps failing would otherwise throw before
        // the band was written, and every administrator who did get the message
        // would get it again on every pass for as long as that one kept failing.
        if (sent.some((one) => one.status === "fulfilled")) await setSetting(KEY, band);
    } catch (error) {
        console.error("polaris: could not report a full disk:", error);
    }
}

/** The disk came back under the mark, so the next time it goes over is news
 *  again. Nothing is announced for it: a problem that solved itself while
 *  nobody was looking is not worth a notification. */
async function clearWarning(): Promise<void> {
    if ((await getSetting(KEY)) !== null) await setSetting(KEY, null);
}
