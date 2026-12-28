/**
 * Which of the account's Polaris TVs a television of an installed app (Places)
 * is: the one that says it has the address the app reaches that television at
 * on its network, or else whose last call came from that address (a TV too old
 * to say, reaching this instance on the same network). Only the account's own TVs, and only televisions the app lets
 * this account see, so nobody finds a TV that is not theirs this way.
 *
 * Server-only.
 */

import type { SessionUser } from "@/lib/session";
import { listTvs } from "@/lib/tv/update-requests";
import { plainAddress } from "@/lib/tv/filter-reach";
import { lanAddressesOf } from "@/lib/tv/lan-addresses";
import { appTelevisions } from "@/lib/app-extensions/registry";

export interface PlaceTv {
    readonly keyId: string;
    readonly name: string;
}

export async function polarisTvOf(user: SessionUser, deviceId: string): Promise<PlaceTv | null> {
    const [televisions, tvs] = await Promise.all([appTelevisions(user), listTvs(user.id)]);
    const address = televisions.find((one) => one.id === deviceId)?.address;
    if (!address) return null;
    const wanted = plainAddress(address);
    const tv =
        tvs.find((one) => lanAddressesOf(one.id).includes(wanted)) ??
        tvs.find((one) => one.address !== null && plainAddress(one.address) === wanted);
    return tv ? { keyId: tv.id, name: tv.name } : null;
}
