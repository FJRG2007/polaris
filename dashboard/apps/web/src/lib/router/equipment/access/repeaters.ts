/**
 * A repeater or mesh node in "universal repeater" mode puts every device behind it
 * on one MAC address: the router sees one device holding several addresses. Never
 * assume one MAC is one device. Pure.
 *
 * What the router can show is the addresses a MAC holds on the network (its lease
 * and the ARP entries answered by it); two or more of them is the sign. A device
 * whose lease moved can hold an old one for a while, so this is a likelihood, and
 * the screen says "looks like". Rules are keyed by address lists, so an approval of
 * such a MAC covers every address behind it; telling the devices apart needs the
 * repeater in bridge mode (UniFi and most mesh systems do that and keep real MACs).
 */

import type { Client } from "../clients/merge";

/** How many devices a MAC seems to carry: 0 for an ordinary device. */
export function repeaterSize(client: Pick<Client, "ips" | "online">): number {
    const count = new Set(client.ips).size;
    return client.online && count >= 2 ? count : 0;
}
