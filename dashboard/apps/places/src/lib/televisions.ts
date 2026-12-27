/**
 * The televisions of Places one account can reach, for the screen that says which
 * of them can take Polaris TV.
 *
 * The same rule as every list here: somebody who lives in the house has all of
 * them, a visitor only the ones they were lent. An address is shown to whoever
 * manages the house, as on the device's own screen.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { ANDROID_TV, ROKU_TV } from "./drivers/tv";
import type { AppHostTypes } from "@polaris/app-host";
import { listAccountAddresses } from "./device-accounts";
import { homeInstall, managesHome } from "./access";
import { placesReach, reachesNothing } from "./sharing";
import { seenBy } from "./reach-view";

type AppTelevision = AppHostTypes["AppTelevision"];
type SessionUser = AppHostTypes["SessionUser"];

/** The most TVs offered; past it the search of Places finds one faster. */
const TV_LIMIT = 200;

/** The system each connection proves: only that system answers its protocol. */
const PLATFORMS: Readonly<Record<string, AppTelevision["platform"]>> = {
    [ANDROID_TV]: "android-tv",
    [ROKU_TV]: "roku"
};

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export async function televisions(user: SessionUser): Promise<readonly AppTelevision[]> {
    const [reach, install] = await Promise.all([placesReach(user), homeInstall()]);
    if (!install || reachesNothing(reach)) return [];
    const seen = seenBy(reach, "devices");
    const rows = await prisma.placeDevice.findMany({
        where: {
            installedAppId: install.id,
            kind: "tv",
            goneAt: null,
            ...(seen === true ? {} : { id: { in: [...seen.keys()] } })
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: TV_LIMIT,
        select: {
            id: true,
            name: true,
            model: true,
            placeId: true,
            place: { select: { name: true } },
            account: { select: { id: true, connection: true } }
        }
    });
    if (rows.length === 0) return [];
    const accountIds = [...new Set(rows.flatMap(({ account }) => account?.id ?? []))];
    const accounts =
        accountIds.length > 0 && (await managesHome(user, reach))
            ? await listAccountAddresses(install.id, accountIds)
            : [];
    const address = new Map(
        accounts.map((account) => [
            account.id,
            account.addresses.find((one) => IPV4.test(one.value))?.value ?? null
        ])
    );
    return rows.map(({ id, name, model, placeId, place, account }) => ({
        id,
        name,
        model,
        platform: account ? (PLATFORMS[account.connection] ?? null) : null,
        place: place?.name ?? null,
        address: account ? (address.get(account.id) ?? null) : null,
        href: `/places/devices?device=${encodeURIComponent(id)}${placeId ? `&place=${encodeURIComponent(placeId)}` : ""}`
    }));
}
