/**
 * Which hardware address is at which IP, from the devices a router already
 * lists, joined with the host's own neighbor table.
 *
 * A device Polaris follows by its MAC (a camera or a smart plug that was given a
 * new address by a new network) is found from this table. The host's table is
 * what the server itself has seen answer; the router's client list is what the
 * router has seen on every network it serves, including ones the server has no
 * leg on. The host's entries win where both name an address, because it is the
 * one read live.
 *
 * Nothing here scans: the router lists come from the clients cache (a list read
 * in the last minutes is returned at once, the router is asked again behind it),
 * and a router that does not answer in time is left out.
 *
 * Server-only.
 */

import { storedEquipment } from "../service";
import { vendorOf } from "./vendor";
import { readClients } from "./service";
import { readNeighborTable } from "@/lib/storage-whereabouts/neighbors";

/** A router read that takes longer than this is left out of the answer. */
const ROUTER_WAIT_MS = 4000;

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** The parts of a router client this needs. */
export interface ClientAddress {
    readonly mac: string;
    readonly ip: string | null;
    readonly online: boolean;
}

/** IP -> MAC for the devices a router lists as online at an IPv4 address. */
export function clientTable(clients: readonly ClientAddress[]): Map<string, string> {
    const table = new Map<string, string>();
    for (const client of clients) {
        if (!client.online || !client.ip || !IPV4.test(client.ip) || !client.mac) continue;
        table.set(client.ip, client.mac);
    }
    return table;
}

/** The host's table with the router's entries added where the host has none for
 *  an address. */
export function mergeTables(
    hosts: ReadonlyMap<string, string>,
    routers: ReadonlyMap<string, string>
): Map<string, string> {
    return new Map([...routers, ...hosts]);
}

export async function withinWait<T>(promise: Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const quiet = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ROUTER_WAIT_MS);
    });
    try {
        return await Promise.race([promise.catch(() => null), quiet]);
    } finally {
        clearTimeout(timer);
    }
}

/** What every router Polaris manages lists, as IP -> MAC. Empty where there is
 *  none or none answered. */
export async function routerClientTable(): Promise<Map<string, string>> {
    const routers = (await storedEquipment().catch(() => [])).filter(
        (stored) => stored.kind === "routeros"
    );
    const lists = await Promise.all(
        routers.map((stored) => withinWait(readClients(stored.id).then((held) => held.clients)))
    );
    const table = new Map<string, string>();
    for (const list of lists)
        if (list) for (const [ip, mac] of clientTable(list)) table.set(ip, mac);
    return table;
}

/** The neighbor table the apps are given: the host's, plus what the routers list. */
export async function readLanTable(): Promise<Map<string, string>> {
    const [hosts, routers] = await Promise.all([
        readNeighborTable().catch(() => new Map<string, string>()),
        routerClientTable().catch(() => new Map<string, string>())
    ]);
    return mergeTables(hosts, routers);
}

/** The maker of a hardware address, or null. */
export async function vendorOfMac(mac: string): Promise<string | null> {
    return vendorOf(mac);
}
