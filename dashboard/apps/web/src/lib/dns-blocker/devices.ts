/**
 * The network view: every device the log saw, with the name it goes by and the
 * groups whose lists it gets. Pure, so who lands in which group is asserted
 * without a container.
 */

import { ipInCidr } from "@polaris/core";
import type { SeenDevice } from "./query-log";
import type { DnsSettings } from "./settings";

/** A device as the Devices section lists it. */
export interface NetworkDevice extends SeenDevice {
    /** A name given by hand here, which wins over the router's. */
    readonly ownName: string;
    /** The groups it blocks with; empty is everybody's lists. */
    readonly groups: readonly string[];
}

/** A group entry with `*` read as any run of characters. */
function globMatches(pattern: string, name: string): boolean {
    const source = pattern
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${source}$`).test(name);
}

/** Whether one group entry (an address, a range or a name pattern) holds a device. */
export function clientMatches(entry: string, address: string, names: readonly string[]): boolean {
    if (entry === address) return true;
    if (entry.includes("/")) return ipInCidr(address, entry);
    return names.some((name) => name !== "" && globMatches(entry, name));
}

/**
 * The devices the log saw, named and grouped the way the engine treats them:
 * a device gets every group one of its entries matches, by address, range or
 * any name it goes by.
 */
export function networkDevices(
    seen: readonly SeenDevice[],
    settings: Pick<DnsSettings, "devices" | "clientGroups">
): NetworkDevice[] {
    const own = new Map(settings.devices.map((device) => [device.address, device.name]));
    return seen.map((device) => {
        const ownName = own.get(device.address) ?? "";
        const names = [ownName, device.name.toLowerCase()];
        const named = settings.clientGroups.filter((group) =>
            group.clients.some((entry) => clientMatches(entry, device.address, names))
        );
        // A device named by no group takes its network's.
        const applied = named.length
            ? named
            : settings.clientGroups.filter((group) =>
                  group.networks?.some((network) => ipInCidr(device.address, network))
              );
        const groups = applied.map((group) => group.name);
        return { ...device, ownName, groups };
    });
}

type Range = [number, number];

const IPV4_ENTRY = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/;

/** The first and last address an IPv4 address or range covers, as numbers. */
function rangesOf(entry: string): Range[] {
    const match = IPV4_ENTRY.exec(entry);
    if (!match) return [];
    const address = match[1]!.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
    const size = 2 ** (32 - Number(match[2] ?? 32));
    const first = address - (address % size);
    return [[first, first + size - 1]];
}

const dotted = (value: number) =>
    [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

/**
 * The ranges that cover a network except the devices of device groups. The
 * engine adds up every entry a client matches, so this is what lets a device
 * group win over its network's group. A name pattern is known only for the
 * devices named here.
 */
export function networkKeys(
    network: string,
    settings: Pick<DnsSettings, "devices" | "clientGroups">
): string[] {
    let left = rangesOf(network);
    const excluded = settings.clientGroups
        .flatMap((group) => group.clients)
        .flatMap((entry) => {
            const own = rangesOf(entry);
            if (own.length) return own;
            return settings.devices
                .filter((device) => globMatches(entry, device.name))
                .flatMap((device) => rangesOf(device.address));
        });
    for (const [from, to] of excluded)
        left = left.flatMap(([first, last]): Range[] => {
            if (to < first || from > last) return [[first, last]];
            const kept: Range[] = [];
            if (from > first) kept.push([first, from - 1]);
            if (to < last) kept.push([to + 1, last]);
            return kept;
        });
    const keys: string[] = [];
    for (const [first, last] of left)
        for (let at = first; at <= last; ) {
            let size = 1;
            let bits = 32;
            while (bits > 0 && at % (size * 2) === 0 && at + size * 2 - 1 <= last) {
                size *= 2;
                bits -= 1;
            }
            keys.push(`${dotted(at)}/${bits}`);
            at += size;
        }
    return keys;
}
