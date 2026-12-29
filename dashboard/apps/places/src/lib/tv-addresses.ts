/**
 * The Android TVs of Places and the address each is reached at, for installing
 * Polaris TV on one. Only the televisions this account reaches.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { ANDROID_TV } from "./drivers/tv";
import { homeInstall, managesHome } from "./access";
import type { AppHostTypes } from "@polaris/app-host";
import { placesReach, reachesNothing } from "./sharing";
import { seenBy } from "./reach-view";
import { listAccountAddresses } from "./device-accounts";

type SessionUser = AppHostTypes["SessionUser"];
type AppTvs = AppHostTypes["AppTvs"];

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** The most televisions listed. */
const TV_LIMIT = 200;

export async function tvsOnNetwork(viewer: SessionUser): Promise<AppTvs> {
    const [install, reach] = await Promise.all([homeInstall(), placesReach(viewer)]);
    if (!install || reachesNothing(reach)) return { tvs: [], network: false };
    // Sweeping the network is how a TV is connected, which is for whoever manages the house.
    const network = await managesHome(viewer, reach);
    const seen = seenBy(reach, "devices");
    const devices = await prisma.placeDevice.findMany({
        where: {
            installedAppId: install.id,
            kind: "tv",
            goneAt: null,
            accountId: { not: null },
            ...(seen === true ? {} : { id: { in: [...seen.keys()] } })
        },
        take: TV_LIMIT,
        select: { id: true, name: true, accountId: true }
    });
    if (devices.length === 0) return { tvs: [], network };
    const [android, accounts] = await Promise.all([
        prisma.placeDeviceAccount.findMany({
            where: { installedAppId: install.id, connection: ANDROID_TV },
            select: { id: true }
        }),
        listAccountAddresses(install.id)
    ]);
    const addresses = new Map(
        accounts.flatMap((account) => {
            const ip = account.addresses.map((one) => one.value).find((value) => IPV4.test(value));
            return ip ? [[account.id, ip] as const] : [];
        })
    );
    const androidIds = new Set(android.map((account) => account.id));
    return {
        network,
        tvs: devices.flatMap((device) => {
            const address = androidIds.has(device.accountId!) ? addresses.get(device.accountId!) : undefined;
            return address ? [{ id: device.id, name: device.name, address }] : [];
        })
    };
}

/** Switch one of those on, and open an app on it when one is named: the same
 *  presses as its buttons in Places, with the same permission, record and
 *  wake-up. */
export async function powerOnTv(
    viewer: SessionUser,
    id: string,
    open?: string
): Promise<{ error?: string } | null> {
    const install = await homeInstall();
    if (!install) return null;
    const { operateFromBrowser } = await import("./device-operation");
    const press = (action: string, command: unknown) =>
        operateFromBrowser(viewer, install.id, id, action, command, null);
    let answer = await press("turn-on", undefined);
    if (answer.error === undefined && open) {
        answer = await press("launch", { action: "launch", app: open });
    }
    return answer.error === undefined ? {} : { error: answer.error };
}
