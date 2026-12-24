/**
 * Where a camera is when the address it was saved with does not answer.
 *
 * Two questions the camera dialog asks, both answered from what is already
 * known before anything is scanned:
 *
 * - `addressHint`: does the stored address answer? If not and the camera's MAC
 *   is known, where does that MAC answer now?
 * - `findByPort`: with no MAC to go by, which devices on the networks this
 *   server reaches have the camera's port open? The same address list the other
 *   local scans use (`subnetTargets`), so no wider than they are.
 *
 * Nothing here writes anything to the router.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { portOpen } from "./discovery";
import { locateMac, macsAt } from "./integrations/mac-locate";
import { subnetTargets, legNetworkLookup } from "./integrations/lan-unit";
import { canonicalMac, pickNewAddress } from "./address-follow";

/** The part of a camera the questions need. */
export interface HintedCamera {
    readonly address: string;
    readonly hardwareAddress: string | null;
    readonly reachVia: string;
    readonly rtspPort: number;
    readonly onvifPort: number | null;
}

export type AddressHint =
    /** The stored address answers: nothing to suggest. */
    | { readonly state: "ok" }
    /** Its MAC answers at another address. */
    | { readonly state: "moved"; readonly address: string; readonly mac: string }
    /** Not answering and nowhere to be found by MAC; `mac` says whether one is known. */
    | { readonly state: "missing"; readonly mac: boolean };

/** More devices than this are not listed: a network full of web servers is not a
 *  list anybody picks from. */
const FIND_LIMIT = 20;
const FIND_CONCURRENCY = 32;
const FIND_TIMEOUT_MS = 700;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function portsOf(camera: Pick<HintedCamera, "rtspPort" | "onvifPort">): number[] {
    return [camera.rtspPort, ...(camera.onvifPort ? [camera.onvifPort] : [])];
}

async function answers(camera: HintedCamera, address: string): Promise<boolean> {
    const open = await Promise.all(portsOf(camera).map((port) => portOpen(address, port, 1500)));
    return open.some(Boolean);
}

/** What the camera dialog suggests for a camera that already exists. */
export async function addressHint(camera: HintedCamera): Promise<AddressHint> {
    const stored = camera.address.trim();
    // A name follows the camera on its own, and one behind another server's
    // relay is on a network this server cannot see.
    if (camera.reachVia !== "direct" || !IPV4.test(stored)) return { state: "ok" };
    if (await answers(camera, stored)) return { state: "ok" };
    const mac = canonicalMac(camera.hardwareAddress);
    if (!mac) return { state: "missing", mac: false };
    const found = await locateMac(mac, { avoid: stored });
    if (!found) return { state: "missing", mac: true };
    const address = pickNewAddress(stored, mac, [
        { address: found, mac, answers: await answers(camera, found) }
    ]);
    return address ? { state: "moved", address, mac } : { state: "missing", mac: true };
}

/** One device found with the camera's port open. */
export interface FoundDevice {
    readonly address: string;
    readonly mac: string | null;
    readonly vendor: string | null;
    /** The network it is on when that is not this server's own. */
    readonly network: string | null;
}

/** Devices on the reached networks with this port open, each with its MAC and
 *  maker where the neighbor table and the OUI registry know them. */
export async function findByPort(port: number, except: string): Promise<FoundDevice[]> {
    const targets = (await subnetTargets()).filter((address) => address !== except);
    const open: string[] = [];
    let next = 0;
    const worker = async () => {
        while (open.length < FIND_LIMIT) {
            const address = targets[next++];
            if (address === undefined) return;
            if (await portOpen(address, port, FIND_TIMEOUT_MS)) open.push(address);
        }
    };
    await Promise.all(Array.from({ length: Math.min(FIND_CONCURRENCY, targets.length) }, worker));
    const [macs, networkOf] = await Promise.all([macsAt(open), legNetworkLookup()]);
    return Promise.all(
        open
            .slice(0, FIND_LIMIT)
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .map(async (address) => {
                const mac = macs.get(address) ?? null;
                const network = networkOf(address);
                return {
                    address,
                    mac,
                    vendor: mac ? await host.hostNetwork.vendorOf(mac).catch(() => null) : null,
                    network: network ? (network.name ?? network.cidr) : null
                };
            })
    );
}
