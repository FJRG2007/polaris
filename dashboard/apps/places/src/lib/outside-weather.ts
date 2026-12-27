/**
 * The weather outside one account's home, for a screen of core that shows it: a
 * connected Polaris TV.
 *
 * The home is the account's own - the oldest house on the personal shelf that has
 * a location, any other kind of place after the houses - or, for a visitor, a
 * place they were lent whole. When no place of the household has a location, it
 * is the weather where this Polaris reaches the internet from, approximately, so
 * it shows with no setup; a visitor gets no such answer, since it would say where
 * the household is. The location itself never leaves: only the reading and the
 * place's (or town's) name do.
 *
 * Server-only.
 */

import { listed, placesLimit } from "./limit";
import { prisma } from "@polaris/db";
import { homeInstall } from "./access";
import { lentPlaces } from "./sharing";
import { host } from "@polaris/app-host";
import { weatherAt } from "./panel-weather";
import { serverSpot } from "./server-spot";
import { weatherGroup } from "./weather-kinds";
import type { AppHostTypes } from "@polaris/app-host";

type OutsideWeather = AppHostTypes["OutsideWeather"];
type SessionUser = AppHostTypes["SessionUser"];

/** Far more homes than one account has; the first with a location answers. */
const PLACES_READ = 50;

export async function outsideWeather(user: SessionUser): Promise<OutsideWeather | null> {
    const [install, lives] = await Promise.all([
        homeInstall(),
        host.session.sessionCan(user, "home.read")
    ]);
    if (!install) return null;
    const lent = lives ? null : await lentPlaces(user.id);
    if (lent?.length === 0) return null;
    const limited = listed(await placesLimit(user.id), "view");
    const reached = lent && limited ? lent.filter((id) => limited.includes(id)) : (lent ?? limited);
    const places = await prisma.place.findMany({
        where: {
            installedAppId: install.id,
            latitude: { not: null },
            longitude: { not: null },
            ...(lent ? {} : { orgId: null }),
            ...(reached ? { id: { in: reached } } : {})
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: PLACES_READ,
        select: { name: true, kind: true, latitude: true, longitude: true }
    });
    const home = places.find((place) => place.kind === "house") ?? places[0];
    if (home && home.latitude !== null && home.longitude !== null) {
        return reading(home.name, home.latitude, home.longitude);
    }
    // Where the server stands says nothing a limit was meant to keep, but a
    // limited or visiting account is not told the house's weather for it.
    if (reached) return null;
    const spot = await serverSpot();
    return spot ? reading(spot.name, spot.latitude, spot.longitude) : null;
}

async function reading(
    place: string,
    latitude: number,
    longitude: number
): Promise<OutsideWeather | null> {
    const now = await weatherAt(latitude, longitude);
    const group = now && weatherGroup(now.code);
    if (!now || !group) return null;
    return { place, group, temperature: now.temperature, high: now.high, low: now.low };
}
