/**
 * The one private address a fenced job may need: Polaris itself, which the job
 * reports back to. An install reached over the internet needs no exception; one
 * whose address is on the LAN gets that address and nothing beside it.
 */

import { lookup } from "node:dns/promises";
import { appBaseUrl } from "@/lib/domain-service";
import { isFenceAllowable } from "@polaris/core";

export interface CallbackRoute {
    /** Private addresses the fence lets through. */
    readonly allow: string[];
    /** `name:address` entries, since a fenced job's public resolvers cannot
     *  answer a name only the LAN knows. */
    readonly hosts: string[];
}

export const NO_CALLBACK: CallbackRoute = { allow: [], hosts: [] };

export async function callbackRoute(url?: string): Promise<CallbackRoute> {
    try {
        const { hostname } = new URL(url ?? (await appBaseUrl()));
        const found = await lookup(hostname, { all: true, family: 4 });
        const allow = found.map((entry) => entry.address).filter(isFenceAllowable).slice(0, 4);
        const [first] = allow;
        return first && hostname !== first ? { allow, hosts: [`${hostname}:${first}`] } : { allow, hosts: [] };
    } catch {
        // No exception is the safe answer: the job cannot report and says so.
        return NO_CALLBACK;
    }
}
