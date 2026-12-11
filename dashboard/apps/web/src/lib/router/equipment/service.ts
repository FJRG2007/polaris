/**
 * The router and controllers the Router app manages, kept and read.
 *
 * Kept as one setting: a home has a router and a controller or two, never a
 * table's worth. Passwords are sealed with the instance key before they are
 * written and are never handed to a browser. Nothing is kept until it has
 * answered once with the credentials given, so a typo never becomes a stored
 * device that fails on every read.
 *
 * Server-only.
 */

import { z } from "zod";
import { randomUUID } from "node:crypto";
import { getSetting, setSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { RouterOs, RouterOsError, fetchStatus, type RosStatus } from "./routeros";
import { UnifiController, UnifiError, fetchUnifiStatus, type UnifiStatus } from "./unifi";
import {
    PinMismatchError,
    UnreachableError,
    httpTransport,
    readFingerprint,
    type Transport
} from "./transport";
import {
    MAX_EQUIPMENT,
    baseUrl,
    defaultPort,
    equipmentInputSchema,
    storedEquipmentSchema,
    summaryOf,
    type EquipmentSummary,
    type StoredEquipment
} from "./schema";

export const EQUIPMENT_KEY = "router.equipment";

export const planKey = (routerId: string) => `router.equipment.networks.${routerId}`;
export const wanKey = (routerId: string) => `router.equipment.wan.${routerId}`;
export const wifiKey = (routerId: string) => `router.equipment.wifi.${routerId}`;
/** Which controller records carry one router's networks: a controller serves every router. */
export const unifiMapKey = (routerId: string, controllerId: string) =>
    `router.equipment.unifi-map.${routerId}.${controllerId}`;

export type EquipmentRefusalCode =
    | "unreachable"
    | "certificateChanged"
    | "needsFingerprint"
    | "auth"
    | "forbidden"
    | "rejected"
    | "notFound"
    | "unexpected"
    | "limit"
    | "duplicate"
    | "missing"
    | "locked"
    | "unconfirmed"
    | "wifiPassword"
    | "wanNoGateway"
    | "wifiNeedsTrunk";

/** A reason the screen says in the reader's words; `detail` is the device's own, if any. */
export class EquipmentRefusal extends Error {
    constructor(
        readonly code: EquipmentRefusalCode,
        readonly detail = ""
    ) {
        super(code);
        this.name = "EquipmentRefusal";
    }
}

/** A device's own error, said as one of ours. */
export function refusalFrom(error: unknown): EquipmentRefusal {
    if (error instanceof EquipmentRefusal) return error;
    if (error instanceof PinMismatchError) return new EquipmentRefusal("certificateChanged");
    if (error instanceof UnreachableError) return new EquipmentRefusal("unreachable");
    if (error instanceof RouterOsError) {
        const code = error.code === "notFound" ? "notFound" : error.code;
        return new EquipmentRefusal(code, error.detail);
    }
    if (error instanceof UnifiError) return new EquipmentRefusal(error.code, error.detail);
    throw error;
}

const storedListSchema = z.array(z.unknown());

export async function storedEquipment(): Promise<StoredEquipment[]> {
    const raw = await getSetting(EQUIPMENT_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    const list = storedListSchema.safeParse(parsed);
    if (!list.success) return [];
    // One unreadable entry never hides the others.
    return list.data.flatMap((one) => {
        const entry = storedEquipmentSchema.safeParse(one);
        return entry.success ? [entry.data] : [];
    });
}

async function keep(list: readonly StoredEquipment[]): Promise<void> {
    await setSetting(EQUIPMENT_KEY, JSON.stringify(list));
}

export async function listEquipment(): Promise<EquipmentSummary[]> {
    return (await storedEquipment()).map(summaryOf);
}

export async function findEquipment(id: string): Promise<StoredEquipment> {
    const found = (await storedEquipment()).find((one) => one.id === id);
    if (!found) throw new EquipmentRefusal("missing");
    return found;
}

/** How a kept device is reached. `transport` is swapped in tests. */
export function routerOf(stored: StoredEquipment, transport?: Transport, fresh = false): RouterOs {
    const password = openText(stored.sealedPassword);
    if (password === null) throw new EquipmentRefusal("auth");
    return new RouterOs(
        { base: baseUrl(stored), username: stored.username, password },
        transport ?? httpTransport(stored.fingerprint, fresh)
    );
}

/** `unifiOs` null tries a console's sign-in first, for a controller not yet known. */
export function controllerOf(
    stored: StoredEquipment,
    transport?: Transport,
    unifiOs: boolean | null = stored.unifiOs
): UnifiController {
    const password = openText(stored.sealedPassword);
    if (password === null) throw new EquipmentRefusal("auth");
    return new UnifiController(
        {
            base: baseUrl(stored),
            username: stored.username,
            password,
            site: stored.site,
            unifiOs
        },
        transport ?? httpTransport(stored.fingerprint)
    );
}

/** The certificate a device presents, for the operator to accept before anything is sent. */
export async function probeCertificate(
    input: unknown
): Promise<{ fingerprint: string; port: number }> {
    const parsed = equipmentInputSchema.parse({ ...(input as object), fingerprint: null });
    const port = parsed.port ?? defaultPort(parsed.kind, parsed.scheme);
    try {
        return { fingerprint: await readFingerprint({ ...parsed, port }), port };
    } catch (error) {
        throw refusalFrom(error);
    }
}

export type EquipmentStatus =
    | { readonly kind: "routeros"; readonly status: RosStatus }
    | { readonly kind: "unifi"; readonly status: UnifiStatus };

async function statusOf(
    stored: StoredEquipment,
    transport?: Transport,
    firstContact = false
): Promise<EquipmentStatus> {
    try {
        if (stored.kind === "routeros")
            return { kind: "routeros", status: await fetchStatus(routerOf(stored, transport)) };
        return {
            kind: "unifi",
            status: await fetchUnifiStatus(
                controllerOf(stored, transport, firstContact ? null : stored.unifiOs)
            )
        };
    } catch (error) {
        throw refusalFrom(error);
    }
}

/** Adds a device once it has answered with the credentials given. */
export async function addEquipment(
    input: unknown,
    transport?: Transport
): Promise<EquipmentSummary> {
    const parsed = equipmentInputSchema.parse(input);
    if (parsed.scheme === "https" && !parsed.fingerprint)
        throw new EquipmentRefusal("needsFingerprint");
    const list = await storedEquipment();
    if (list.length >= MAX_EQUIPMENT) throw new EquipmentRefusal("limit");
    const port = parsed.port ?? defaultPort(parsed.kind, parsed.scheme);
    if (list.some((one) => one.host === parsed.host && one.port === port))
        throw new EquipmentRefusal("duplicate");
    const stored: StoredEquipment = {
        id: randomUUID(),
        kind: parsed.kind,
        name: parsed.name,
        host: parsed.host,
        port,
        scheme: parsed.scheme,
        username: parsed.username,
        sealedPassword: sealText(parsed.password),
        site: parsed.site,
        fingerprint: parsed.fingerprint || null,
        unifiOs: false,
        managed: false,
        addedAt: new Date().toISOString()
    };
    const status = await statusOf(stored, transport, true);
    const kept = status.kind === "unifi" ? { ...stored, unifiOs: status.status.unifiOs } : stored;
    // Read again: another tab may have added one while this one was answering.
    await keep([...(await storedEquipment()), kept]);
    return summaryOf(kept);
}

export async function removeEquipment(id: string): Promise<StoredEquipment> {
    const list = await storedEquipment();
    const found = list.find((one) => one.id === id);
    if (!found) throw new EquipmentRefusal("missing");
    const rest = list.filter((one) => one.id !== id);
    await keep(rest);
    const maps = rest
        .filter((other) => other.kind !== found.kind)
        .map((other) =>
            found.kind === "routeros"
                ? unifiMapKey(found.id, other.id)
                : unifiMapKey(other.id, found.id)
        );
    const owned = found.kind === "routeros" ? [planKey(id), wanKey(id), wifiKey(id)] : [];
    await Promise.all([...owned, ...maps].map((key) => setSetting(key, null)));
    return found;
}

export type EquipmentReading =
    | { readonly ok: true; readonly reading: EquipmentStatus }
    | { readonly ok: false; readonly code: EquipmentRefusalCode; readonly detail: string };

/** One device's live state, or why it could not be read: a status read never throws. */
export async function readEquipment(id: string, transport?: Transport): Promise<EquipmentReading> {
    try {
        return { ok: true, reading: await statusOf(await findEquipment(id), transport) };
    } catch (error) {
        const refusal = refusalFrom(error);
        return { ok: false, code: refusal.code, detail: refusal.detail };
    }
}
