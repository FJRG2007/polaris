/**
 * What a network is called for people. Pure, and free of server code: the screen
 * imports it.
 */

import type { ClientNetwork } from "./merge";

/** The router's own network (a bridge no plan network describes) is `own`; any other is its name. */
export function networkLabel(network: Pick<ClientNetwork, "name" | "native">, own: string): string {
    return network.native ? own : network.name;
}
