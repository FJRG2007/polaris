/**
 * What is playing on a television of Places, read from the Polaris TV it runs.
 *
 * Seeing and controlling it both take the right to operate that television. The
 * Polaris TV is found by the television's address, and only counts when whoever
 * connected it reaches this television too: the same private address exists in
 * every other house.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type * as core from "@polaris/core";
import { host } from "@polaris/app-host";
import { requireNearby } from "./nearby";
import { ANDROID_TV } from "./drivers/tv";
import type { AppHostTypes } from "@polaris/app-host";
import { listAccountAddresses } from "./device-accounts";
import type { NowPlaying, NowPlayingCommand } from "./now-playing-kinds";
import { countDeviceUse, placesReach, requireDeviceControl } from "./sharing";

type SessionUser = AppHostTypes["SessionUser"];

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** The address of an Android TV of this install, or null for anything else. */
async function addressOf(installedAppId: string, deviceId: string): Promise<string | null> {
    const device = await prisma.placeDevice.findFirst({
        where: { id: deviceId, installedAppId, kind: "tv", goneAt: null },
        select: { account: { select: { id: true, connection: true } } }
    });
    if (device?.account?.connection !== ANDROID_TV) return null;
    const [account] = await listAccountAddresses(installedAppId, [device.account.id]);
    return account?.addresses.find((one) => IPV4.test(one.value))?.value ?? null;
}

/** The keys of the Polaris TVs on this television, newest first. */
async function tvKeys(
    viewer: SessionUser,
    installedAppId: string,
    deviceId: string
): Promise<string[]> {
    // A dashboard older than this app has no such service.
    if (!host.tvPlayback?.tvsAt) return [];
    const address = await addressOf(installedAppId, deviceId);
    if (!address) return [];
    const keys: string[] = [];
    for (const tv of await host.tvPlayback.tvsAt(address)) {
        const owner = tv.userId === viewer.id ? viewer : await host.mcp.actingUser(tv.userId);
        if (!owner) continue;
        const reach = await placesReach(owner);
        if ((reach.everything ? reach.within?.devices.has(deviceId) ?? true : reach.devices.has(deviceId))) keys.push(tv.keyId);
    }
    return keys;
}

/** Null when nothing plays, or there is no Polaris TV to say what does. */
export async function readNowPlaying(
    viewer: SessionUser,
    installedAppId: string,
    deviceId: string,
    heldArtworkId: string | null
): Promise<NowPlaying | null> {
    await requireDeviceControl(viewer, deviceId, "press");
    for (const key of await tvKeys(viewer, installedAppId, deviceId)) {
        const playing = await host.tvPlayback.readPlaying(key, heldArtworkId);
        if (playing) return playing;
    }
    return null;
}

/** False when what it was meant for is no longer playing. */
export async function commandNowPlaying(
    viewer: SessionUser,
    installedAppId: string,
    deviceId: string,
    command: NowPlayingCommand,
    /** Where the browser says it is, for a grant fenced to the place. */
    where: core.ReportedLocation | null = null
): Promise<boolean> {
    const lent = await requireDeviceControl(viewer, deviceId, "press");
    if (lent?.nearbyMeters) {
        const device = await prisma.placeDevice.findFirst({
            where: { id: deviceId, installedAppId },
            select: { placeId: true }
        });
        await requireNearby(lent.nearbyMeters, device?.placeId ?? null, where);
    }
    for (const key of await tvKeys(viewer, installedAppId, deviceId)) {
        if (!(await host.tvPlayback.sendPlaybackCommand(key, command))) continue;
        await countDeviceUse(lent);
        if (lent) {
            // As with the remote's keys, only a visitor's presses are recorded.
            await host.accessGrants.recordGrantUse({
                grantId: lent.id,
                subjectType: lent.subjectType,
                subjectId: lent.subjectId,
                targetType: "device",
                targetId: deviceId,
                userId: viewer.id,
                action: "press",
                outcome: "done"
            });
        }
        return true;
    }
    return false;
}
