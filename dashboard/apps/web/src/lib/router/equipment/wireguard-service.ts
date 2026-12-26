/**
 * Reading and writing the router's own WireGuard interfaces and peers. The
 * interface's private key is made by the router and never read; a road-warrior
 * device's key pair is made here, shown once in its config and dropped. A change
 * that fails half way takes back what it made. Server-only.
 */

import * as wg from "./wireguard";
import type { RosRecord } from "./routeros";
import type { Transport } from "./transport";
import { newKeyPair } from "./wireguard-keys";
import { holdingRouter } from "./network-service";
import { EquipmentRefusal, findRouter, refusalFrom, routerOf } from "./service";

type Router = ReturnType<typeof routerOf>;

/** `strict` for a read a write is decided on: a peer list that failed is not an empty one. */
async function readAll(router: Router, strict = false) {
    const peerList = router.list(wg.PEERS, wg.PEER_FIELDS);
    const [interfaces, peers, addresses, rules] = await Promise.all([
        router.list(wg.INTERFACES, wg.INTERFACE_FIELDS),
        strict ? peerList : peerList.catch(() => [] as RosRecord[]),
        router.list(wg.ADDRESSES, ["address", "interface"]),
        router.list(wg.FILTER, ["chain", "action", "protocol", "dst-port", "disabled"], {
            chain: "input"
        })
    ]);
    return { interfaces, peers, addresses, rules };
}

/** The router's interfaces with their peers, handshakes and traffic. */
export async function readInterfaces(
    routerId: string,
    transport?: Transport
): Promise<wg.WireguardInterface[]> {
    const stored = await findRouter(routerId);
    try {
        const all = await readAll(routerOf(stored, transport));
        return wg.readWireguard(all.interfaces, all.peers, all.addresses, all.rules);
    } catch (error) {
        throw refusalFrom(error);
    }
}

/** What a failed step has made so far, taken back in reverse. */
async function undoing<T>(undo: (() => Promise<unknown>)[], run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        for (const step of undo.reverse()) await step().catch(() => undefined);
        throw refusalFrom(error);
    }
}

const idOf = (record: RosRecord) => record[".id"] ?? record.ret;

export async function createInterface(input: unknown, transport?: Transport) {
    const parsed = wg.interfaceInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    return holdingRouter(parsed.routerId, async () => {
        const router = routerOf(stored, transport);
        const undo: (() => Promise<unknown>)[] = [];
        return undoing(undo, async () => {
            const held = await router.list(wg.INTERFACES, ["name", "listen-port"]);
            if (
                held.some(
                    (one) => one.name === parsed.name || one["listen-port"] === String(parsed.port)
                )
            )
                throw new EquipmentRefusal("duplicate");
            const addresses = await router.list(wg.ADDRESSES, ["address"]);
            if (addresses.some((one) => wg.overlaps(one.address ?? "", parsed.address)))
                throw new EquipmentRefusal("addressTaken");
            // The router makes the key pair itself when the interface is added.
            const made = await router.add(wg.INTERFACES, {
                name: parsed.name,
                "listen-port": String(parsed.port)
            });
            const id = idOf(made);
            if (id) undo.push(() => router.remove(wg.INTERFACES, id));
            const address = await router.add(wg.ADDRESSES, wg.addressFields(parsed));
            const addressId = idOf(address);
            if (addressId) undo.push(() => router.remove(wg.ADDRESSES, addressId));
            if (parsed.openFirewall) {
                const first = (await router.list(wg.FILTER, [".id", "chain", "dynamic"])).find(
                    (one) => one.chain === "input" && one.dynamic !== "true"
                )?.[".id"];
                await router.add(wg.FILTER, {
                    ...wg.firewallFields(parsed),
                    ...(first ? { "place-before": first } : {})
                });
            }
            return "applied" as const;
        });
    });
}

/** Removes an interface, its peers, and the address and rule Polaris wrote for it. */
export async function removeInterface(input: unknown, transport?: Transport) {
    const parsed = wg.removeInterfaceSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    return holdingRouter(parsed.routerId, async () => {
        try {
            const router = routerOf(stored, transport);
            const all = await readAll(router, true);
            const found = all.interfaces.find((one) => one.name === parsed.name);
            if (!found?.[".id"]) throw new EquipmentRefusal("rejected");
            for (const peer of all.peers)
                if (peer.interface === parsed.name && peer[".id"])
                    await router.remove(wg.PEERS, peer[".id"]);
            const ours = async (menu: string, tag: string) =>
                (await router.list(menu, [".id", "comment"])).filter(
                    (one) => one.comment === tag && one[".id"]
                );
            for (const record of await ours(wg.FILTER, wg.firewallTag(parsed.name)))
                await router.remove(wg.FILTER, record[".id"]!);
            for (const record of await ours(wg.ADDRESSES, wg.addressTag(parsed.name)))
                await router.remove(wg.ADDRESSES, record[".id"]!);
            await router.remove(wg.INTERFACES, found[".id"]);
            return "applied" as const;
        } catch (error) {
            throw refusalFrom(error);
        }
    });
}

async function interfaceOf(router: Router, name: string) {
    const all = await readAll(router, true);
    const found = wg
        .readWireguard(all.interfaces, all.peers, all.addresses, all.rules)
        .find((one) => one.name === name);
    if (!found) throw new EquipmentRefusal("rejected");
    return found;
}

export async function addPeer(input: unknown, transport?: Transport) {
    const parsed = wg.peerInputSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    return holdingRouter(parsed.routerId, async () => {
        try {
            const router = routerOf(stored, transport);
            const found = await interfaceOf(router, parsed.interface);
            if (found.peers.length >= wg.MAX_PEERS) throw new EquipmentRefusal("limit");
            if (found.peers.some((one) => one.publicKey === parsed.publicKey))
                throw new EquipmentRefusal("duplicate");
            await router.add(wg.PEERS, wg.peerFields(parsed));
            return "applied" as const;
        } catch (error) {
            throw refusalFrom(error);
        }
    });
}

export async function removePeer(input: unknown, transport?: Transport) {
    const parsed = wg.removePeerSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    return holdingRouter(parsed.routerId, async () => {
        try {
            await routerOf(stored, transport).remove(wg.PEERS, parsed.id);
            return "applied" as const;
        } catch (error) {
            throw refusalFrom(error);
        }
    });
}

export interface RoadWarriorResult {
    /** The file to import, with the device's private key. Shown once, never stored. */
    readonly config: string;
    readonly address: string;
}

/** Adds a device that dials in and returns the config to put on it. */
export async function addRoadWarrior(
    input: unknown,
    transport?: Transport
): Promise<RoadWarriorResult> {
    const parsed = wg.roadWarriorSchema.parse(input);
    const stored = await findRouter(parsed.routerId);
    return holdingRouter(parsed.routerId, async () => {
        try {
            const router = routerOf(stored, transport);
            const found = await interfaceOf(router, parsed.interface);
            if (!found.address || !found.port || !found.publicKey)
                throw new EquipmentRefusal("rejected");
            if (found.peers.length >= wg.MAX_PEERS) throw new EquipmentRefusal("limit");
            const address = wg.nextFreeAddress(found.address, found.peers);
            const network = wg.networkOf(found.address);
            if (!address || !network) throw new EquipmentRefusal("limit");
            const local = wg.lanNetworks(
                await router.list(wg.ADDRESSES, ["address", "interface", "dynamic", "disabled"]),
                (await router.list(wg.INTERFACES, ["name"])).map((one) => one.name ?? "")
            );
            const keys = newKeyPair();
            await router.add(
                wg.PEERS,
                wg.peerFields({
                    routerId: parsed.routerId,
                    interface: parsed.interface,
                    label: parsed.label,
                    publicKey: keys.publicKey,
                    allowedAddress: [address],
                    endpoint: null,
                    endpointPort: null,
                    keepalive: 0
                })
            );
            return {
                address,
                config: wg.clientConfig({
                    privateKey: keys.privateKey,
                    address,
                    dns: parsed.dns,
                    routerPublicKey: found.publicKey,
                    endpoint: parsed.endpoint,
                    port: found.port,
                    allowedIps: parsed.fullTunnel ? ["0.0.0.0/0"] : [network, ...local],
                    keepalive: wg.DEFAULT_KEEPALIVE
                })
            };
        } catch (error) {
            throw refusalFrom(error);
        }
    });
}
