/**
 * Who a storage on the local network is, as opposed to where it is.
 *
 * A NAS reached by address is reached by an address its router lent it. When the
 * lease changes - a reboot, a router swap, a lease that simply ran out - the box
 * is still on the shelf, still answering, and Polaris keeps dialing a number
 * nobody answers on. Worse, the router can lend that number to something else,
 * and then Polaris hands the stored password to whatever picked it up.
 *
 * So a storage remembers what the device it talked to looked like: the hardware
 * address the host saw it under, and what its SMB server says about itself before
 * anybody signs in (its server GUID and its NetBIOS and DNS names). Those are what
 * "the same device" is checked against, never the address.
 *
 * Pure: everything here is a value in and a value out, so the rule that decides
 * whether credentials may go somewhere is tested without a network.
 */

import { z } from "zod";
import { isLocalAddress, macHex } from "@polaris/core";

/** What a device said about itself, or what the host's neighbor table said
 *  about it. Every field is optional because every source can be missing: the
 *  limited edition cannot read the neighbor table, and an SMB server can leave
 *  any name out of its challenge. */
export interface DeviceIdentity {
    /** The hardware address, as `aa:bb:cc:dd:ee:ff`. */
    readonly mac?: string;
    /** The SMB server's GUID from its NEGOTIATE answer, as 32 lowercase hex digits. */
    readonly serverGuid?: string;
    /** Its NetBIOS computer name, uppercase. */
    readonly netbiosName?: string;
    /** Its DNS computer name, lowercase. */
    readonly dnsName?: string;
}

/** What is stored on the connection: the identity, plus where and when it was
 *  last seen answering as itself. */
export interface RememberedIdentity extends DeviceIdentity {
    readonly address: string;
    /** ISO time. */
    readonly seenAt: string;
}

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const GUID = /^[0-9a-f]{32}$/;

/** The stored column, read defensively: it is JSON an older build may have
 *  written, and a shape that does not parse is "nothing remembered", never a
 *  reason to fail a connection. */
export const rememberedIdentitySchema = z.object({
    mac: z.string().regex(MAC).optional(),
    serverGuid: z.string().regex(GUID).optional(),
    netbiosName: z.string().min(1).max(64).optional(),
    dnsName: z.string().min(1).max(255).optional(),
    address: z.string().min(1).max(255),
    seenAt: z.string().min(1).max(64)
});

export function readRemembered(value: unknown): RememberedIdentity | null {
    const parsed = rememberedIdentitySchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** One normal spelling of a hardware address, or undefined for one that is not
 *  usable - including the all-zero address an incomplete neighbor entry shows. */
export function normalizeMac(value: string | undefined | null): string | undefined {
    return macHex(value)?.match(/../g)!.join(":");
}

/** Identity fields in their stored spelling, empty ones dropped. */
export function normalizeIdentity(identity: DeviceIdentity): DeviceIdentity {
    const mac = normalizeMac(identity.mac);
    const serverGuid = identity.serverGuid?.toLowerCase().replace(/[^0-9a-f]/g, "");
    const netbiosName = identity.netbiosName?.trim().toUpperCase();
    const dnsName = identity.dnsName?.trim().toLowerCase().replace(/\.$/, "");
    return {
        ...(mac ? { mac } : {}),
        // An all-zero GUID is what a server sends when it has none to give.
        ...(serverGuid && GUID.test(serverGuid) && !/^0+$/.test(serverGuid) ? { serverGuid } : {}),
        ...(netbiosName ? { netbiosName } : {}),
        ...(dnsName ? { dnsName } : {})
    };
}

/** Whether there is anything in an identity that could tell one device from
 *  another. A name alone is not that: two NAS boxes out of the same carton are
 *  called the same thing until somebody renames one. */
export function canConfirm(identity: DeviceIdentity | null | undefined): boolean {
    if (!identity) return false;
    const normal = hardFacts(normalizeIdentity(identity));
    return Boolean(normal.mac || normal.serverGuid);
}

/**
 * Whether a server GUID is only the device's name spelled as bytes.
 *
 * Some servers (a UniFi UNAS among them) fill their GUID with the ASCII of their
 * own name, zero-padded: "unas-pro" is `756e61732d70726f0000...`. That GUID
 * changes whenever the name does - a factory reset or a firmware update that
 * puts the factory name back - so it proves exactly as much as the name: nothing.
 * A name longer than the GUID's 16 bytes is cut there, so a full-length GUID that
 * is the start of the name counts too.
 */
export function guidIsName(identity: DeviceIdentity): boolean {
    const guid = identity.serverGuid;
    if (!guid || !GUID.test(guid)) return false;
    const bytes = guid.match(/../g)!.map((pair) => Number.parseInt(pair, 16));
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end -= 1;
    if (end === 0) return false;
    const text = bytes.slice(0, end);
    if (!text.every((byte) => byte >= 0x20 && byte <= 0x7e)) return false;
    const spelled = String.fromCharCode(...text).toLowerCase();
    const names = [identity.netbiosName, identity.dnsName, identity.dnsName?.split(".")[0]]
        .filter((name): name is string => Boolean(name))
        .map((name) => name.trim().toLowerCase());
    return names.some(
        (name) => name === spelled || (end === bytes.length && name.startsWith(spelled))
    );
}

/** An identity with a GUID that is only its name taken out: what is left is
 *  what can actually tell one device from another. */
function hardFacts(identity: DeviceIdentity): DeviceIdentity {
    return guidIsName(identity) ? { ...identity, serverGuid: undefined } : identity;
}

export type Verdict =
    /** It is the device that was remembered. */
    | "same"
    /** It is positively somebody else. */
    | "different"
    /** Nothing either way: no hardware address and no GUID to compare. */
    | "unknown";

/**
 * Whether what answers now is the device that was remembered.
 *
 * The two hard facts are the hardware address and the SMB server GUID. A name is
 * a tie-breaker, never a proof. The rule:
 *
 * - at least one hard fact has to agree. A device that only shares a name is
 *   not confirmed, because a name is exactly what an impostor would copy and
 *   exactly what two identical boxes share.
 * - a hard fact that disagrees is forgiven only when the name agrees too. That
 *   covers the two honest changes: a NAS with two network ports moved to the
 *   other one (a new hardware address, the same GUID), and a server whose GUID
 *   is regenerated on restart (a new GUID, the same hardware address).
 * - one fact agreeing and one disagreeing under a different name is refused. A
 *   device that renamed itself AND changed its GUID is rare, and the cost of
 *   being wrong is a password handed to a stranger.
 * - a GUID that is only the device's name in bytes (`guidIsName`) is not a hard
 *   fact. A UNAS that went back to its factory name changed its GUID with it,
 *   and the hardware address that still agrees is what decides.
 */
export function compareIdentity(
    remembered: DeviceIdentity | null | undefined,
    observed: DeviceIdentity | null | undefined
): Verdict {
    if (!remembered || !observed) return "unknown";
    const was = normalizeIdentity(remembered);
    const now = normalizeIdentity(observed);
    // A GUID that only spells the device's name is a name, and is weighed as one.
    const wasHard = hardFacts(was);
    const nowHard = hardFacts(now);

    let agree = 0;
    let conflict = 0;
    for (const key of ["mac", "serverGuid"] as const) {
        const a = wasHard[key];
        const b = nowHard[key];
        if (!a || !b) continue;
        if (a === b) agree += 1;
        else conflict += 1;
    }

    const wasName = nameOf(was);
    const nowName = nameOf(now);
    const nameAgrees = Boolean(wasName && nowName && wasName === nowName);
    const nameConflicts = Boolean(wasName && nowName && wasName !== nowName);

    if (agree === 0) {
        // Nothing hard agreed. A name that disagrees is a different server
        // saying so. A hard fact that disagreed under the same name is one of
        // the honest changes when the other fact still agrees - and when that
        // other fact could not be read this time, it is not known either way.
        if (nameConflicts) return "different";
        if (conflict > 0) return nameAgrees && unread(wasHard, nowHard) ? "unknown" : "different";
        return "unknown";
    }
    if (conflict === 0) return "same";
    return nameAgrees ? "same" : "different";
}

/** Whether a hard fact that was remembered is missing from what answers now:
 *  the neighbor table could not be read, or the server sent no GUID. */
function unread(was: DeviceIdentity, now: DeviceIdentity): boolean {
    return (["mac", "serverGuid"] as const).some((key) => Boolean(was[key]) && !now[key]);
}

function nameOf(identity: DeviceIdentity): string | undefined {
    return identity.netbiosName ?? identity.dnsName?.split(".")[0]?.toUpperCase();
}

/**
 * Fold a fresh observation into what was remembered, once it is known to be the
 * same device: what was missing is filled in and what changed honestly (a GUID
 * regenerated, the other network port) is replaced.
 */
export function mergeIdentity(
    remembered: DeviceIdentity | null | undefined,
    observed: DeviceIdentity,
    address: string,
    seenAt: Date
): RememberedIdentity {
    const was = remembered ? normalizeIdentity(remembered) : {};
    const now = normalizeIdentity(observed);
    return { ...was, ...now, address, seenAt: seenAt.toISOString() };
}

/** Every other host address on the /24 an address sits on, nearest first, so a
 *  device that moved a few leases along is found in the first round. Empty for
 *  an address that is not on a private network: Polaris never sweeps the
 *  internet looking for a NAS. */
export function neighbourhoodOf(address: string): string[] {
    if (!isLocalAddress(address)) return [];
    const parts = address.split(".").map(Number);
    const prefix = parts.slice(0, 3).join(".");
    const own = parts[3]!;
    const order: number[] = [];
    for (let step = 1; step < 255; step += 1) {
        if (own + step <= 254) order.push(own + step);
        if (own - step >= 1) order.push(own - step);
    }
    return order.map((last) => `${prefix}.${last}`);
}

/** The same /24, plus every /24 the server is on now. Where a device is looked
 *  for after its address stopped answering: the network may have been replaced
 *  (a new router, another range), so the old /24 alone finds nothing. For each
 *  last octet nearest the old one first, every subnet in turn - a NAS that kept
 *  its lease number on a new range is the first thing asked. The server's own
 *  addresses are never asked. Falls back to the old /24 when the server's
 *  addresses are not known. Pure. */
export function searchSpace(stored: string, current: readonly string[]): string[] {
    const nets = new Set<string>();
    const own = new Set(current);
    for (const ip of current) if (isLocalAddress(ip)) nets.add(ip.split(".").slice(0, 3).join("."));
    if (isLocalAddress(stored)) nets.add(stored.split(".").slice(0, 3).join("."));
    if (nets.size === 0) return [];
    const base = Number(stored.split(".")[3] ?? 1) || 1;
    const octets: number[] = [];
    for (let step = 0; step < 255; step += 1) {
        if (base + step <= 254) octets.push(base + step);
        if (step > 0 && base - step >= 1) octets.push(base - step);
    }
    // The stored /24 goes last: it just stopped answering at its own address.
    const storedNet = stored.split(".").slice(0, 3).join(".");
    const ordered = [...nets].sort((a, b) => Number(a === storedNet) - Number(b === storedNet));
    const out: string[] = [];
    for (const octet of octets) {
        for (const net of ordered) {
            const ip = `${net}.${octet}`;
            if (ip !== stored && !own.has(ip)) out.push(ip);
        }
    }
    return out;
}

/** How a device is named to a person: its name when it gave one, else its
 *  hardware address, else nothing. */
export function deviceLabel(identity: DeviceIdentity | null | undefined): string | null {
    if (!identity) return null;
    return identity.netbiosName ?? identity.dnsName ?? normalizeMac(identity.mac) ?? null;
}
