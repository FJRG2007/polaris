/**
 * Which machines on the local network are cameras and devices of Places, for the
 * router's client list.
 *
 * A camera keeps its address and, once seen, its hardware address. A device keeps
 * neither: its connection does (an address field, which may itself be a hardware
 * address, plus the one it was learned to answer as). The hardware address is
 * matched first; an IP only when nothing says that machine is a different one.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { AppHostTypes } from "@polaris/app-host";
import { homeInstall } from "./access";
import { canonicalMac } from "./address-follow";
import { listAccountAddresses } from "./device-accounts";

type LanAddress = AppHostTypes["LanAddress"];
type AppLanDevice = AppHostTypes["AppLanDevice"];
type ListedType = NonNullable<AppLanDevice["type"]>;

/** Device kinds as the router's list names them; anything else is just a device. */
const TYPES: Readonly<Record<string, ListedType>> = {
    lock: "lock",
    opener: "lock",
    climate: "climate",
    air: "climate",
    dehumidifier: "climate",
    switch: "plug",
    outlet: "plug",
    light: "light",
    sensor: "sensor",
    appliance: "appliance",
    litter: "appliance",
    tv: "tv"
};

/** The most devices of matched connections read for one list. */
const DEVICE_LIMIT = 500;

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

interface Stored {
    readonly mac: string | null;
    readonly ip: string | null;
}

/** The asked machine a stored address is, hardware address first. */
function finder(addresses: readonly LanAddress[]) {
    const byMac = new Map(addresses.map((one) => [one.mac, one]));
    const byIp = new Map(addresses.flatMap((one) => (one.ip ? [[one.ip, one] as const] : [])));
    return (stored: Stored): string | null => {
        if (stored.mac && byMac.has(stored.mac)) return stored.mac;
        // A known hardware address that is not this one means the IP was handed on.
        if (stored.mac || !stored.ip) return null;
        return byIp.get(stored.ip)?.mac ?? null;
    };
}

export async function lanDevices(
    addresses: readonly LanAddress[]
): Promise<readonly AppLanDevice[]> {
    const install = await homeInstall();
    if (!install || addresses.length === 0) return [];
    const find = finder(addresses);
    const macs = addresses.map((one) => one.mac);
    const ips = addresses.flatMap((one) => (one.ip ? [one.ip] : []));
    const [cameras, accounts] = await Promise.all([
        prisma.camera.findMany({
            where: {
                installedAppId: install.id,
                OR: [
                    { hardwareAddress: { in: macs } },
                    // Only a camera reached from here is on a network these addresses mean.
                    { address: { in: ips }, reachVia: "direct" }
                ]
            },
            select: { id: true, name: true, address: true, hardwareAddress: true, placeId: true }
        }),
        listAccountAddresses(install.id)
    ]);
    const found: AppLanDevice[] = [];
    const taken = new Set<string>();
    const place = (id: string | null) => (id ? `&place=${encodeURIComponent(id)}` : "");
    // A camera first: it may also be a device of a connection.
    for (const camera of cameras) {
        const mac = find({ mac: camera.hardwareAddress, ip: camera.address.trim() });
        if (!mac || taken.has(mac)) continue;
        taken.add(mac);
        found.push({
            mac,
            name: camera.name,
            type: "camera",
            href: `/places/cameras?open=${encodeURIComponent(camera.id)}${place(camera.placeId)}`
        });
    }

    const matched = new Map<string, { mac: string; label: string }>();
    for (const account of accounts)
        for (const address of account.addresses) {
            const own = canonicalMac(address.value);
            const ip = IPV4.test(address.value) ? address.value : null;
            const mac = find({ mac: own ?? canonicalMac(address.mac), ip });
            if (mac && !taken.has(mac)) matched.set(account.id, { mac, label: account.label });
        }
    if (matched.size === 0) return found;
    const devices = await prisma.placeDevice.findMany({
        where: { installedAppId: install.id, accountId: { in: [...matched.keys()] }, goneAt: null },
        orderBy: { createdAt: "asc" },
        take: DEVICE_LIMIT,
        select: { id: true, name: true, kind: true, accountId: true, placeId: true }
    });
    for (const [accountId, { mac, label }] of matched) {
        const own = devices.filter((device) => device.accountId === accountId);
        const first = own[0];
        if (!first || taken.has(mac)) continue;
        taken.add(mac);
        const types = new Set(own.map((device) => TYPES[device.kind] ?? "device"));
        found.push(
            own.length === 1
                ? {
                      mac,
                      name: first.name,
                      type: [...types][0]!,
                      href: `/places/devices?device=${encodeURIComponent(first.id)}${place(first.placeId)}`
                  }
                : {
                      // A hub or a strip: the machine is the connection, not any one thing on it.
                      mac,
                      name: label,
                      type: types.size === 1 ? [...types][0]! : null,
                      href: `/places/devices?account=${encodeURIComponent(accountId)}${place(first.placeId)}`
                  }
        );
    }
    return found;
}
