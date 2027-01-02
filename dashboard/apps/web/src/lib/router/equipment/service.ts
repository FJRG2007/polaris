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

import { SCREEN_DEADLINE_MS, within } from "./deadline";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { getSetting, setSetting } from "@/lib/setting-store";
import { devicesKey, joinsKey } from "@/lib/router/alerts/rules";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { RouterOs, RouterOsError, fetchStatus, type RosStatus } from "./routeros";
import {
    UnifiController,
    UnifiError,
    fetchUnifiStatus,
    type UnifiSession,
    type UnifiSessionStore,
    type UnifiStatus
} from "./unifi";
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
import { driftKey, forgetDrift } from "./wifi-drift-state";

export const EQUIPMENT_KEY = "router.equipment";

/** What the last scan recommended for a device, and what was put off. */
export const recommendationsKey = (routerId: string) => `router.recommendations.${routerId}`;
export const planKey = (routerId: string) => `router.equipment.networks.${routerId}`;
export const wanKey = (routerId: string) => `router.equipment.wan.${routerId}`;
/** The sealed PPPoE passwords of one router's lines. */
export const pppoeKey = (routerId: string) => `router.equipment.pppoe.${routerId}`;
/** Who made a router's saved internet lines: a person, or Polaris on its own. */
export const wanMakerKey = (routerId: string) => `router.equipment.wan-maker.${routerId}`;
export const wifiKey = (routerId: string) => `router.equipment.wifi.${routerId}`;
/** What Polaris keeps of the devices on one router's networks: names, first and last seen. */
export const clientsKey = (routerId: string) => `router.equipment.clients.${routerId}`;
/** The named policies of one router's devices, and which device was given which. */
export const policiesKey = (routerId: string) => `router.equipment.policies.${routerId}`;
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
    | "wifiBreached"
    | "badWifiPassword"
    | "wifiShort"
    | "wifiIdentity"
    | "wanNoGateway"
    | "pppoePassword"
    | "wanProbeIsDns"
    | "wifiNeedsTrunk"
    | "noBridge"
    | "portsApart"
    | "filteringOff"
    | "linesUnreadable"
    | "networksUnreadable"
    | "noDaemon"
    | "daemonAway"
    | "noAvx"
    | "portTaken"
    | "controllerRunning"
    | "adoptFailed"
    | "noLanAddress"
    | "notSameNetwork"
    | "changed"
    | "clientNoAddress"
    | "clientNoNetwork"
    | "clientProtected"
    | "clientAlreadyFixed"
    | "clientRefused"
    | "clientTooMany"
    | "clientSelf"
    | "clientAlreadyOut"
    | "clientOffline"
    | "clientOnline"
    | "clientHasRules"
    | "clientLeased"
    | "clientNoClock"
    | "clientWifiDown"
    | "policyMissing"
    | "policyTooMany"
    | "policyName"
    | "addressTaken"
    | "nameTaken";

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

/**
 * Every entry as written, read or not: a write keeps the ones this version
 * cannot read instead of dropping them and their credentials.
 */
async function storedEntries(): Promise<unknown[]> {
    const raw = await getSetting(EQUIPMENT_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    const list = storedListSchema.safeParse(parsed);
    return list.success ? list.data : [];
}

function readable(entries: readonly unknown[]): StoredEquipment[] {
    return entries.flatMap((one) => {
        const entry = storedEquipmentSchema.safeParse(one);
        return entry.success ? [entry.data] : [];
    });
}

function entryId(entry: unknown): unknown {
    return typeof entry === "object" && entry !== null ? (entry as { id?: unknown }).id : undefined;
}

export async function storedEquipment(): Promise<StoredEquipment[]> {
    // One unreadable entry never hides the others.
    return readable(await storedEntries());
}

async function keep(entries: readonly unknown[]): Promise<void> {
    await setSetting(EQUIPMENT_KEY, JSON.stringify(entries));
}

let writing: Promise<unknown> = Promise.resolve();

/** One change to the kept list at a time, each reading what the one before it wrote. */
function serialized<T>(change: () => Promise<T>): Promise<T> {
    const next = writing.then(change, change);
    writing = next.catch(() => undefined);
    return next;
}

/** How long a controller's sign-in is reused before it is asked for again. */
const SESSION_TTL_MS = 20 * 60_000;
const unifiSessions = new Map<string, { readonly session: UnifiSession; readonly until: number }>();

function sessionStore(stored: StoredEquipment): UnifiSessionStore {
    const key = `${stored.id}:${stored.username}:${stored.sealedPassword}:${baseUrl(stored)}:${stored.site}`;
    return {
        load: () => {
            const found = unifiSessions.get(key);
            if (found && found.until > Date.now()) return found.session;
            unifiSessions.delete(key);
            return null;
        },
        save: (session) => {
            for (const [other, entry] of unifiSessions)
                if (other.startsWith(`${stored.id}:`) || entry.until <= Date.now())
                    unifiSessions.delete(other);
            if (session) unifiSessions.set(key, { session, until: Date.now() + SESSION_TTL_MS });
        }
    };
}

function forgetSessions(id: string): void {
    for (const key of unifiSessions.keys()) if (key.startsWith(`${id}:`)) unifiSessions.delete(key);
}

export async function listEquipment(): Promise<EquipmentSummary[]> {
    return (await storedEquipment()).map(summaryOf);
}

export async function findEquipment(id: string): Promise<StoredEquipment> {
    const found = (await storedEquipment()).find((one) => one.id === id);
    if (!found) throw new EquipmentRefusal("missing");
    return found;
}

/** The kept device, when it is a RouterOS router; `missing` for anything else. */
export async function findRouter(id: string): Promise<StoredEquipment> {
    const stored = await findEquipment(id);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    return stored;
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

/**
 * `unifiOs` null tries a console's sign-in first, for a controller not yet
 * known; that first contact signs in afresh and keeps nothing. A kept
 * controller reuses its sign-in between reads.
 */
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
        transport ?? httpTransport(stored.fingerprint),
        unifiOs === null ? undefined : sessionStore(stored)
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
    const port = parsed.port ?? defaultPort(parsed.kind, parsed.scheme);
    const admissible = (entries: readonly unknown[]) => {
        const list = readable(entries);
        if (list.length >= MAX_EQUIPMENT) throw new EquipmentRefusal("limit");
        if (list.some((one) => one.host === parsed.host && one.port === port))
            throw new EquipmentRefusal("duplicate");
    };
    admissible(await storedEntries());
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
    // Checked again: another tab may have added one while this one was answering.
    await serialized(async () => {
        const entries = await storedEntries();
        admissible(entries);
        await keep([...entries, kept]);
    });
    return summaryOf(kept);
}

/** Keeps a device Polaris itself set up and has already reached: the controller it runs. */
export async function keepEquipment(stored: StoredEquipment): Promise<EquipmentSummary> {
    const kept = storedEquipmentSchema.parse(stored);
    return serialized(async () => {
        const entries = await storedEntries();
        const list = readable(entries);
        if (list.some((one) => one.id === kept.id)) return summaryOf(kept);
        if (list.length >= MAX_EQUIPMENT) throw new EquipmentRefusal("limit");
        await keep([...entries, kept]);
        return summaryOf(kept);
    });
}

export async function removeEquipment(id: string): Promise<StoredEquipment> {
    return serialized(async () => {
        const entries = await storedEntries();
        const list = readable(entries);
        const found = list.find((one) => one.id === id);
        if (!found) throw new EquipmentRefusal("missing");
        observed.delete(id);
        await keep(entries.filter((one) => entryId(one) !== id));
        forgetSessions(id);
        const maps = list
            .filter((other) => other.id !== id && other.kind !== found.kind)
            .map((other) =>
                found.kind === "routeros"
                    ? unifiMapKey(found.id, other.id)
                    : unifiMapKey(other.id, found.id)
            );
        const owned =
            found.kind === "routeros"
                ? [
                      planKey(id),
                      wanKey(id),
                      pppoeKey(id),
                      wifiKey(id),
                      clientsKey(id),
                      policiesKey(id),
                      driftKey(id),
                      joinsKey(id),
                      devicesKey(id)
                  ]
                : [];
        owned.push(recommendationsKey(id));
        await Promise.all([...owned, ...maps].map((key) => setSetting(key, null)));
        // Loaded here: the store reads this module's keys.
        if (found.kind === "routeros")
            await (await import("./clients/known-store")).forgetKnown(id).catch(() => undefined);
        if (found.kind === "unifi")
            for (const router of list.filter((one) => one.kind === "routeros"))
                await forgetDrift(router.id, id);
        return found;
    });
}

export type EquipmentReading =
    | { readonly ok: true; readonly reading: EquipmentStatus }
    | { readonly ok: false; readonly code: EquipmentRefusalCode; readonly detail: string };

const observed = new Map<string, { readonly at: number; readonly reading: EquipmentReading }>();

/** The last status read of a device, when it is younger than `maxAgeMs`: what alerts reuse instead of asking again. */
export function observedReading(
    id: string,
    now: number,
    maxAgeMs: number
): EquipmentReading | null {
    const found = observed.get(id);
    return found && now - found.at < maxAgeMs ? found.reading : null;
}

/** `readEquipment` for a screen: a device that takes too long reads as unreachable. */
export function readEquipmentInTime(
    id: string,
    ms = SCREEN_DEADLINE_MS,
    transport?: Transport
): Promise<EquipmentReading> {
    return within(readEquipment(id, transport), ms, {
        ok: false as const,
        code: "unreachable" as const,
        detail: ""
    });
}

/** One device's live state, or why it could not be read: a status read never throws. */
export async function readEquipment(id: string, transport?: Transport): Promise<EquipmentReading> {
    let answer: EquipmentReading;
    try {
        answer = { ok: true, reading: await statusOf(await findEquipment(id), transport) };
    } catch (error) {
        const refusal = refusalFrom(error);
        answer = { ok: false, code: refusal.code, detail: refusal.detail };
    }
    // Only a real read is kept; a removed device's entry is cleared with it.
    if (!transport) observed.set(id, { at: Date.now(), reading: answer });
    return answer;
}
