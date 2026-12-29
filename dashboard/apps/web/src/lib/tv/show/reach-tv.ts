/**
 * Getting a Polaris TV to take what was just sent to it: a TV in standby, or one
 * where the Polaris app is not in front, may never collect it. Where an
 * installed app can reach that television (Places, over the Android TV remote),
 * Polaris switches it on and opens the Polaris TV app itself.
 *
 * Server-only.
 */

import type { SessionUser } from "@/lib/session";
import { isOver } from "@/lib/cast/cast-session";
import { actingUser } from "@/lib/mcp/acting-user";
import { listTvs } from "@/lib/tv/update-requests";
import { plainAddress } from "@/lib/tv/filter-reach";
import { POLARIS_TV_APP } from "@/lib/cast/android-tv";
import { lanAddressesOf } from "@/lib/tv/lan-addresses";
import { appTvs, powerOnAppTv } from "@/lib/app-extensions/registry";
import { OPEN_WITHIN_MS, type Show, type ShowRegistry } from "./shows";

/** How long a TV that is listening takes to open a show by itself. */
export const OPENS_BY_ITSELF_MS = 4_000;
const LOOK_EVERY_MS = 250;
/** The longest a switch-on and an app launch take. */
const REACHING_MS = 60_000;

/** The television of an installed app that is this Polaris TV: by the address it
 *  says or calls from, else by a name only one of each goes by. */
async function televisionOf(viewer: SessionUser, keyId: string): Promise<string | null> {
    const known = await appTvs(viewer);
    const tvs = known.tvs.filter((one) => one.id);
    if (tvs.length === 0) return null;
    const mine = await listTvs(viewer.id);
    const tv = mine.find((one) => one.id === keyId);
    if (!tv) return null;
    const addresses = [...lanAddressesOf(keyId), ...(tv.address ? [tv.address] : [])].map(plainAddress);
    const named = (name: string) => name.trim().toLowerCase();
    const sameName = tvs.filter((one) => named(one.name) === named(tv.name));
    const onlyOne = mine.filter((one) => named(one.name) === named(tv.name)).length === 1;
    const found =
        tvs.find((one) => addresses.includes(plainAddress(one.address))) ??
        (sameName.length === 1 && onlyOne ? sameName[0] : undefined);
    return found?.id ?? null;
}

/** Whether the TV's page took the show (or it ended) within `ms`. */
async function taken(show: Show, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (show.claimedAt === null && !isOver(show.state) && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
    }
    return show.claimedAt !== null || isOver(show.state);
}

/** Never throws: a show that cannot be helped along waits for its TV, and says
 *  why when it is given up on. */
export async function reachTv(shows: ShowRegistry, show: Show): Promise<void> {
    try {
        const viewer = await actingUser(show.userId);
        if (!viewer) return;
        const television = await televisionOf(viewer, show.keyId);
        if (!television) {
            show.missed = "notLinked";
            return;
        }
        if (await taken(show, OPENS_BY_ITSELF_MS)) return;
        show.openBy = Date.now() + REACHING_MS + OPEN_WITHIN_MS;
        const answer = await powerOnAppTv(viewer, television, POLARIS_TV_APP.name);
        show.openBy = Date.now() + OPEN_WITHIN_MS;
        show.missed = answer ? "cannotWake" : "notLinked";
        if (!answer || answer.error) {
            if (answer?.error) console.warn(`tv: could not wake a TV for a show - ${answer.error}`);
            return;
        }
        // Collected while the app was not in front: offered again, now that it is.
        if (!(await taken(show, OPENS_BY_ITSELF_MS))) shows.renew(show);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`tv: could not wake a TV for a show - ${reason}`);
    }
}
