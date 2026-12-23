/**
 * The alerts Game servers declares in its manifest (`notificationKinds`), and the
 * two looks that have no other home: how the last change to a server went, and
 * how full its disk is.
 *
 * Every alert goes through `notify`, so the account's own toggles, mutes and
 * quiet hours apply to it like to any other. Best-effort: none of them fails the
 * work it reports on.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { withTimeout } from "@polaris/core";
import * as world from "./minecraft/world";
import { ownerLocale, ownerWords } from "./owner-words";

export const GAME_ALERTS = {
    serverDown: "game-servers.server-down",
    jobFailed: "game-servers.job-failed",
    jobFinished: "game-servers.job-finished",
    firstJoin: "game-servers.first-join",
    accessRequest: "game-servers.access-request",
    anticheat: "game-servers.anticheat",
    resourcesLow: "game-servers.resources-low"
} as const;

export interface GameAlert {
    readonly userId: string;
    readonly event: (typeof GAME_ALERTS)[keyof typeof GAME_ALERTS];
    readonly title: string;
    readonly body: string;
    readonly href: string;
    readonly level?: "info" | "success" | "warning" | "danger";
    readonly actionRequired?: boolean;
}

export async function tellGameOwner(alert: GameAlert): Promise<void> {
    try {
        await host.notificationsDispatch.notify(alert);
    } catch (error) {
        console.error(`game-servers: the alert ${alert.event} could not be raised:`, error);
    }
}

/** How old a finished deploy may be and still be news: what was already there
 *  when this arrived is history, not an alert. */
const NEWS_FOR_MS = 60 * 60 * 1000;

/** The last deploy whose outcome was said, on the install. */
export const DEPLOY_TOLD_KEY = "deployTold";

/** Disk use, out of a hundred, from which a server is nearly out of room, and
 *  under which it has to fall before that is said again. */
export const DISK_FULL_AT = 90;
const DISK_CLEAR_AT = 85;
const DISK_EVERY_MS = 60 * 60 * 1000;
/** How long one server may take to say how full it is: a machine reached over
 *  SSH puts no limit on a command of its own. */
const DISK_ANSWER_MS = 30 * 1000;
export const DISK_KEY = "diskWatch";

interface Watched {
    readonly id: string;
    readonly name: string;
    readonly applicationId: string;
    readonly catalogId: string;
    readonly config: string | null;
}

/** Say once how each server's latest change (a new version, new settings) went. */
async function tellDeploy(ownerId: string, install: Watched, now: Date): Promise<void> {
    const latest = await prisma.deployment.findFirst({
        where: { deployableType: "application", deployableId: install.applicationId },
        orderBy: { createdAt: "desc" },
        select: { id: true, status: true, finishedAt: true }
    });
    if (!latest?.finishedAt || (latest.status !== "failed" && latest.status !== "running")) return;
    if (now.getTime() - latest.finishedAt.getTime() > NEWS_FOR_MS) return;
    const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;
    if (readInstallConfig(install.config)[DEPLOY_TOLD_KEY] === latest.id) return;
    // Recorded first: a server that cannot record it says nothing rather than
    // the same thing every minute.
    await patchInstallConfig(install.id, { [DEPLOY_TOLD_KEY]: latest.id });
    const failed = latest.status === "failed";
    const t = await ownerWords(ownerId, "games");
    await tellGameOwner({
        userId: ownerId,
        event: failed ? GAME_ALERTS.jobFailed : GAME_ALERTS.jobFinished,
        title: t(failed ? "notify.updateFailedTitle" : "notify.updateFinishedTitle", {
            name: install.name
        }),
        body: t(failed ? "notify.updateFailedBody" : "notify.updateFinishedBody"),
        href: `/game-servers/${install.id}`,
        level: failed ? "warning" : "success",
        actionRequired: failed
    });
}

/** Look at the room left where a running Minecraft server keeps its world, at
 *  most hourly, and say so once each time it fills up. */
async function watchDisk(ownerId: string, install: Watched, now: Date): Promise<void> {
    if (install.catalogId !== "minecraft" && install.catalogId !== "minecraft-bedrock") return;
    const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;
    const held = readInstallConfig(install.config)[DISK_KEY] as
        | { at?: string; told?: boolean }
        | null
        | undefined;
    if (held?.at && now.getTime() - Date.parse(held.at) < DISK_EVERY_MS) return;
    const app = await prisma.application.findFirst({
        where: { id: install.applicationId },
        select: { desiredState: true }
    });
    if (app?.desiredState !== "running") return;
    const { withServerContainer } = await import("./minecraft/service");
    const used = await withTimeout(
        withServerContainer(ownerId, install.id, async (server) => {
            const answer = await server.run(["df", "-Pk", world.DATA_DIR]);
            return answer.code === 0 ? world.parseDiskUse(answer.output) : null;
        }),
        DISK_ANSWER_MS,
        "the disk reading took too long"
    ).catch(() => null);
    // A reading that could not be taken changes nothing that was said.
    const told = held?.told === true && (used === null || used >= DISK_CLEAR_AT);
    const tell = !told && used !== null && used >= DISK_FULL_AT;
    await patchInstallConfig(install.id, {
        [DISK_KEY]: { at: now.toISOString(), told: told || tell }
    });
    if (!tell) return;
    const [t, locale] = await Promise.all([ownerWords(ownerId, "games"), ownerLocale(ownerId)]);
    await tellGameOwner({
        userId: ownerId,
        event: GAME_ALERTS.resourcesLow,
        title: t("notify.diskFullTitle", { name: install.name }),
        body: t("notify.diskFullBody", { percent: new Intl.NumberFormat(locale).format(used) }),
        href: `/game-servers/${install.id}/world`,
        level: "warning",
        actionRequired: true
    });
}

/** One owner's servers, for both looks above. */
export async function sweepGameAlerts(ownerId: string, now: Date = new Date()): Promise<void> {
    const installs = await prisma.installedApp.findMany({
        where: { ownerId, status: { not: "removed" }, applicationId: { not: null } },
        select: { id: true, name: true, applicationId: true, catalogId: true, config: true }
    });
    for (const install of installs) {
        const { applicationId, catalogId } = install;
        if (!applicationId || !host.appsCatalog.isGameServerApp(catalogId)) continue;
        const watched = { ...install, applicationId, catalogId };
        await tellDeploy(ownerId, watched, now).catch(() => undefined);
        await watchDisk(ownerId, watched, now).catch(() => undefined);
    }
}
