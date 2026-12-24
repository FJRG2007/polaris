/**
 * The TVs this server knows for one account: the Places TVs it reaches, and, for
 * somebody who manages Places, whatever answers the Android TV remote port on the
 * host's networks and legs (the sweep casting and Places already run).
 *
 * Server-only.
 */

import { isPrivateIp } from "@polaris/core";
import type { SessionUser } from "@/lib/session";
import { REMOTE_PORT } from "@/lib/cast/android-tv";
import { discoverUnits } from "@/lib/cast/discovery";
import { appTvs } from "@/lib/app-extensions/registry";
import { legNetworks } from "@/lib/router/equipment/leg-service";
import { networkLabel, type NetworkTv, type NetworkTvs } from "./network-tvs";

export async function networkTvsFor(viewer: SessionUser): Promise<NetworkTvs> {
    const known = await appTvs(viewer);
    if (known.tvs.length === 0 && !known.network) return { tvs: [], networks: [] };
    const [units, legs] = await Promise.all([
        known.network ? discoverUnits().catch(() => []) : [],
        legNetworks().catch(() => [])
    ]);
    const networks = legs.map((leg) => ({ cidr: leg.network, name: leg.name }));
    const tvs = new Map<string, NetworkTv>();
    for (const unit of units) {
        if (!unit.protocols.includes("androidtv")) continue;
        tvs.set(unit.address, {
            host: unit.address,
            port: REMOTE_PORT,
            name: unit.name,
            network: networkLabel(unit.address, networks)
        });
    }
    // The name somebody gave it in Places wins over what it calls itself.
    for (const tv of known.tvs) {
        if (!isPrivateIp(tv.address)) continue;
        tvs.set(tv.address, {
            host: tv.address,
            port: tvs.get(tv.address)?.port ?? null,
            name: tv.name,
            network: networkLabel(tv.address, networks)
        });
    }
    return { tvs: [...tvs.values()], networks: known.network ? networks : [] };
}
