/**
 * Access points and switches managed by Polaris itself, with no controller:
 * the inform endpoint's logic, adoption, the commands a device is handed, and
 * what the screen reads.
 *
 * Only a device the operator adopts is ever answered. One that informs with the
 * factory key and has not been adopted is listed as waiting and given a 404,
 * which is what a device expects while it waits. Adopting one gives it its own
 * authkey in the reply's management section (or over SSH, for a device that is
 * not informing here yet); the device echoes the configuration version back
 * once it has taken it, and is then adopted.
 *
 * Kept: each adopted device's authkey, sealed like every other secret, and its
 * configuration version. Not kept: what devices report, which arrives again
 * every few seconds and lives in memory only, bounded.
 *
 * Server-only.
 */

import { z } from "zod";
import { randomBytes } from "node:crypto";
import { EquipmentRefusal } from "../service";
import { getHostLanIp } from "@/lib/host-address";
import { forgetSettingReads, getSetting, setSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import {
    DEFAULT_KEY_HEX,
    PacketError,
    newAuthKey,
    openJson,
    readHeader,
    sealJson,
    FLAG
} from "./packet";
import * as messages from "./messages";
import { adoptAddressSchema, normalizeAddressInput } from "./adopt-input";
import { onHostLan } from "./source";
import type { DeviceCommand, DeviceReading, Inform, Reply } from "./messages";

export const NATIVE_KEY = "router.unifi-native";
/** Adopted access points: a building or an airport; the host's memory is the limit, not a product number. */
export const MAX_DEVICES = 20_000;
/** Factory-fresh devices shown as waiting: a bound on what unauthenticated informs can fill. */
const MAX_WAITING = 1024;
/** Adoptions over SSH in flight at once. */
const MAX_CLAIMS = 256;
/** How long an adoption over SSH waits for the device's first inform. */
const CLAIM_MS = 15 * 60_000;
/** A device that has not informed for this long is offline. */
export const OFFLINE_MS = (messages.INFORM_INTERVAL * 3 + 15) * 1000;
const WAITING_TTL_MS = 5 * 60_000;

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

const deviceSchema = z.object({
    mac: z.string().regex(MAC),
    sealedKey: z.string().min(1),
    cfgVersion: z.string().regex(/^[0-9a-f]{16}$/),
    /** True once the device has echoed `cfgVersion` under its own key. */
    adopted: z.boolean(),
    adoptedAt: z.string(),
    /** Where it informed from when adopted: its key goes out under the factory key only to there. */
    source: z.string().regex(IPV4).optional()
});
type NativeDevice = z.infer<typeof deviceSchema>;

const claimSchema = z.object({
    address: z.string().regex(IPV4),
    sealedKey: z.string().min(1),
    cfgVersion: z.string().regex(/^[0-9a-f]{16}$/),
    until: z.number()
});
type Claim = z.infer<typeof claimSchema>;

const stateSchema = z.object({
    devices: z.array(deviceSchema).max(MAX_DEVICES).default([]),
    claims: z.array(claimSchema).max(MAX_CLAIMS).default([])
});
type NativeState = z.infer<typeof stateSchema>;

const EMPTY: NativeState = { devices: [], claims: [] };

async function readState(): Promise<NativeState> {
    const raw = await getSetting(NATIVE_KEY);
    if (!raw) return EMPTY;
    try {
        const parsed = stateSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : EMPTY;
    } catch {
        return EMPTY;
    }
}

/** On the global object, like `memory`: every bundled copy of this module waits on the same one. */
const lock: { writing: Promise<unknown> } = ((
    globalThis as { __polarisInformLock?: { writing: Promise<unknown> } }
).__polarisInformLock ??= { writing: Promise.resolve() });

/** One change to the kept state at a time, each reading what the one before wrote. */
function changeState<T>(
    change: (state: NativeState) => { next: NativeState | null; result: T }
): Promise<T> {
    const run = lock.writing.then(async () => {
        forgetSettingReads();
        const { next, result } = change(await readState());
        if (next) await setSetting(NATIVE_KEY, JSON.stringify(next));
        return result;
    });
    lock.writing = run.catch(() => undefined);
    return run;
}

/* ------------------------------------------------------------ live memory */

interface Waiting {
    readonly reading: DeviceReading;
    /** A device adopted here before that came back on the factory key. */
    readonly reset: boolean;
    readonly source: string;
}

interface Memory {
    readings: Map<string, DeviceReading>;
    waiting: Map<string, Waiting>;
    commands: Map<string, DeviceCommand>;
    hits: Map<string, { count: number; until: number }>;
}

/** On the global object: the route handler and the screen's actions can be bundled apart. */
const memory: Memory = ((globalThis as { __polarisInform?: Memory }).__polarisInform ??= {
    readings: new Map(),
    waiting: new Map(),
    commands: new Map(),
    hits: new Map()
});

/** Keeps a map within `max` entries, dropping the oldest. */
function bounded<V>(map: Map<string, V>, key: string, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value as string);
}

/** Informs per source address per window: a device sends one every few seconds. */
const RATE = { count: 30, windowMs: 10_000 };

export function allowSource(source: string, now = Date.now()): boolean {
    const hit = memory.hits.get(source);
    if (!hit || hit.until <= now) {
        bounded(memory.hits, source, { count: 1, until: now + RATE.windowMs }, 1024);
        return true;
    }
    hit.count += 1;
    return hit.count <= RATE.count;
}

/** For tests: forget everything held in memory. */
export function resetMemory(): void {
    memory.readings.clear();
    memory.waiting.clear();
    memory.commands.clear();
    memory.hits.clear();
}

/* ---------------------------------------------------------------- informs */

export type InformAnswer =
    { readonly status: 200; readonly body: Buffer } | { readonly status: 400 | 404 | 429 };

interface Opened {
    readonly inform: Inform;
    readonly key: string;
    readonly via: "device" | "claim" | "default";
    readonly claim?: Claim;
}

function tryOpen(
    packet: Buffer,
    header: ReturnType<typeof readHeader>,
    key: string
): Inform | null {
    try {
        const parsed = messages.informSchema.safeParse(openJson(packet, header, key));
        // The MAC in the header must be the payload's: anything else is not that device.
        return parsed.success && parsed.data.mac === header.mac ? parsed.data : null;
    } catch (error) {
        if (error instanceof PacketError) return null;
        throw error;
    }
}

function opened(sealed: string): string | null {
    const value = openText(sealed);
    return value && /^[0-9a-f]{32}$/.test(value) ? value : null;
}

/**
 * Answers one inform. `source` is the address it came from, for the rate limit.
 * Never throws for anything a device sends; a 404 is the answer to everything
 * Polaris does not manage.
 */
export async function handleInform(
    packet: Buffer,
    source: string,
    now = Date.now()
): Promise<InformAnswer> {
    if (!allowSource(source, now)) return { status: 429 };
    let header: ReturnType<typeof readHeader>;
    try {
        header = readHeader(packet);
    } catch {
        return { status: 400 };
    }
    const state = await readState();
    const device = state.devices.find((one) => one.mac === header.mac);
    const candidates: Omit<Opened, "inform">[] = [];
    const own = device ? opened(device.sealedKey) : null;
    if (own) candidates.push({ key: own, via: "device" });
    // A claim is tried for a device already listed too: adopting it again by address
    // (after a reset, or after the LAN moved and it lost this server) hands it a new key.
    for (const claim of state.claims.filter((one) => one.until > now && one.address === source)) {
        const key = opened(claim.sealedKey);
        if (key) candidates.push({ key, via: "claim", claim });
    }
    candidates.push({ key: DEFAULT_KEY_HEX, via: "default" });

    let found: Opened | null = null;
    for (const candidate of candidates) {
        const inform = tryOpen(packet, header, candidate.key);
        if (inform) {
            found = { ...candidate, inform };
            break;
        }
    }
    if (!found) return { status: 404 };
    const reading = messages.readingOf(found.inform, now);
    const gcm = (header.flags & FLAG.gcm) !== 0;
    const answer = (reply: Reply, key: string): InformAnswer => ({
        status: 200,
        body: sealJson(reply, { mac: header.mac, keyHex: key, gcm })
    });

    if (found.via === "default") {
        if (!device || device.adopted) {
            bounded(
                memory.waiting,
                header.mac,
                { reading, reset: Boolean(device), source },
                MAX_WAITING
            );
            return { status: 404 };
        }
        if (device.source && device.source !== source) return { status: 404 };
        // Adopting: its own key goes out under the factory key, the one it can read.
        bounded(memory.readings, header.mac, reading, MAX_DEVICES);
        const config = await managementFor(device);
        return config
            ? answer(messages.setManagement(config, now), DEFAULT_KEY_HEX)
            : { status: 404 };
    }

    let current = device;
    if (found.via === "claim" && found.claim) {
        const claim = found.claim;
        current = await changeState((latest) => {
            const existing = latest.devices.find((one) => one.mac === header.mac);
            // Already on the list under this claim's key: an earlier inform took it.
            if (existing && existing.sealedKey === claim.sealedKey)
                return { next: null, result: existing };
            const others = latest.devices.filter((one) => one.mac !== header.mac);
            if (!existing && others.length >= MAX_DEVICES)
                return { next: null, result: undefined };
            // A device adopted again keeps its place and takes the claim's key and address.
            const made: NativeDevice = {
                mac: header.mac,
                sealedKey: claim.sealedKey,
                cfgVersion: claim.cfgVersion,
                adopted: false,
                adoptedAt: existing?.adoptedAt ?? new Date(now).toISOString(),
                source: claim.address
            };
            return {
                next: {
                    devices: existing
                        ? latest.devices.map((one) => (one.mac === header.mac ? made : one))
                        : [...latest.devices, made],
                    claims: latest.claims.filter((one) => one.sealedKey !== claim.sealedKey)
                },
                result: made
            };
        });
        if (!current) return { status: 404 };
    }
    if (!current) return { status: 404 };
    memory.waiting.delete(header.mac);
    bounded(memory.readings, header.mac, reading, MAX_DEVICES);

    if (found.inform.cfgversion !== current.cfgVersion) {
        const config = await managementFor(current);
        return config
            ? answer(messages.setManagement(config, now), found.key)
            : answer(messages.noop(now), found.key);
    }
    if (!current.adopted) {
        const mac = header.mac;
        await changeState((latest) => ({
            next: {
                ...latest,
                devices: latest.devices.map((one) =>
                    one.mac === mac ? { ...one, adopted: true } : one
                )
            },
            result: undefined
        }));
    }
    const command = memory.commands.get(header.mac);
    if (command) {
        memory.commands.delete(header.mac);
        if (command === "forget") await dropDevice(header.mac);
        return answer(messages.commandReply(command, now), found.key);
    }
    return answer(messages.noop(now), found.key);
}

async function managementFor(device: NativeDevice) {
    const [lan, key] = [await getHostLanIp(), opened(device.sealedKey)];
    if (!lan || !IPV4.test(lan) || !key) return null;
    return { authKey: key, cfgVersion: device.cfgVersion, informUrl: messages.informUrlFor(lan) };
}

function newCfgVersion(): string {
    return randomBytes(8).toString("hex");
}

async function dropDevice(mac: string): Promise<void> {
    await changeState((latest) => ({
        next: { ...latest, devices: latest.devices.filter((one) => one.mac !== mac) },
        result: undefined
    }));
    memory.readings.delete(mac);
}

/* --------------------------------------------------------------- adoption */

export const macSchema = z.object({ mac: z.string().trim().toLowerCase().regex(MAC) });

/** What the operator confirmed: the MAC and the address the screen showed them. */
export const adoptWaitingSchema = macSchema.extend({ ip: z.string().trim().regex(IPV4) });

/**
 * Adopts a device that is informing here on the factory key, only if it still
 * informs from the address the operator confirmed: an entry that changed since
 * the confirmation was shown is not adopted.
 */
export async function adoptWaiting(input: unknown): Promise<void> {
    const { mac, ip } = adoptWaitingSchema.parse(input);
    const waiting = memory.waiting.get(mac);
    if (!waiting) throw new EquipmentRefusal("missing");
    if (waiting.source !== ip) throw new EquipmentRefusal("changed");
    if (!(await getHostLanIp())) throw new EquipmentRefusal("noLanAddress");
    const source = IPV4.test(waiting.source) ? waiting.source : undefined;
    await changeState((latest) => {
        const others = latest.devices.filter((one) => one.mac !== mac);
        if (others.length >= MAX_DEVICES) throw new EquipmentRefusal("limit");
        const made: NativeDevice = {
            mac,
            sealedKey: sealText(newAuthKey()),
            cfgVersion: newCfgVersion(),
            adopted: false,
            adoptedAt: new Date().toISOString(),
            source
        };
        return { next: { ...latest, devices: [...others, made] }, result: undefined };
    });
}

/** Runs one command on a device over SSH; swapped in tests. */
export type DeviceShell = (target: {
    host: string;
    username: string;
    password: string;
    command: string;
}) => Promise<{ code: number }>;

async function sshShell(target: Parameters<DeviceShell>[0]): Promise<{ code: number }> {
    const ssh = await import("@polaris/ssh");
    let client: Awaited<ReturnType<typeof ssh.openSshClient>>;
    try {
        // Trust on first use: this is the one connection Polaris makes to it, on the LAN.
        client = await ssh.openSshClient({
            host: target.host,
            port: 22,
            username: target.username,
            auth: { method: "password", password: target.password },
            readyTimeoutMs: 10_000
        });
    } catch (error) {
        const kind = ssh.classifySshFailure(error);
        if (kind === "unreachable") throw new EquipmentRefusal("unreachable");
        if (kind === "login") throw new EquipmentRefusal("auth");
        throw new EquipmentRefusal("adoptFailed");
    }
    try {
        return await ssh.execCommand(client, target.command);
    } finally {
        client.end();
    }
}

/**
 * The command a device runs to inform here with its own key. Both values are
 * checked against their shapes first: they become part of a remote command line.
 */
export function setAdoptCommand(informUrl: string, authKey: string): string {
    if (!/^http:\/\/[0-9.]+:80\/inform$/.test(informUrl)) throw new Error("bad inform url");
    if (!/^[0-9a-f]{32}$/.test(authKey)) throw new Error("bad key");
    return `syswrapper.sh set-adopt ${informUrl} ${authKey}`;
}

/**
 * Adopts a device by its address: signs in over SSH (the factory account on a
 * device that was reset) and tells it to inform here with a key of its own. It
 * joins the list on its first inform.
 */
export async function adoptByAddress(input: unknown, shell: DeviceShell = sshShell): Promise<void> {
    const parsed = adoptAddressSchema.parse(normalizeAddressInput((input ?? {}) as object));
    const lan = await getHostLanIp();
    if (!lan || !IPV4.test(lan)) throw new EquipmentRefusal("noLanAddress");
    // Its informs would be refused from anywhere else: say so before signing in.
    if (!(await onHostLan(parsed.address))) throw new EquipmentRefusal("notSameNetwork");
    const key = newAuthKey();
    const result = await shell({
        host: parsed.address,
        username: parsed.username,
        password: parsed.password,
        command: setAdoptCommand(messages.informUrlFor(lan), key)
    });
    if (result.code !== 0) throw new EquipmentRefusal("adoptFailed");
    const now = Date.now();
    await changeState((latest) => ({
        next: {
            ...latest,
            claims: [
                ...latest.claims.filter((one) => one.until > now && one.address !== parsed.address),
                {
                    address: parsed.address,
                    sealedKey: sealText(key),
                    cfgVersion: newCfgVersion(),
                    until: now + CLAIM_MS
                }
            ].slice(-MAX_CLAIMS)
        },
        result: undefined
    }));
}

/* --------------------------------------------------------------- commands */

export const commandSchema = z.object({
    mac: z.string().trim().toLowerCase().regex(MAC),
    command: z.enum(["locate", "unlocate", "reboot", "forget"])
});

/**
 * Queues a command for the device's next inform. Forgetting resets the device to
 * factory settings when it next informs; one that is offline is taken off the
 * list at once, and its informs go unanswered from then on.
 */
export async function queueCommand(input: unknown): Promise<void> {
    const { mac, command } = commandSchema.parse(input);
    const device = (await readState()).devices.find((one) => one.mac === mac);
    if (!device) {
        if (command === "forget" && memory.waiting.delete(mac)) return;
        throw new EquipmentRefusal("missing");
    }
    const reading = memory.readings.get(mac);
    const online = reading !== undefined && Date.now() - reading.seenAt < OFFLINE_MS;
    if (command === "forget" && (!device.adopted || !online)) {
        memory.commands.delete(mac);
        await dropDevice(mac);
        return;
    }
    if (!device.adopted || !online) throw new EquipmentRefusal("unreachable");
    memory.commands.set(mac, command);
}

/* ------------------------------------------------------------------- view */

export interface NativeDeviceView {
    readonly mac: string;
    readonly stage: "adopting" | "adopted";
    readonly online: boolean;
    readonly reading: DeviceReading | null;
    readonly pending: DeviceCommand | null;
}

export interface NativeView {
    readonly lanAddress: string | null;
    readonly informUrl: string | null;
    readonly devices: readonly NativeDeviceView[];
    readonly waiting: readonly Waiting[];
    /** Addresses adopted over SSH whose device has not informed yet. */
    readonly claims: readonly string[];
}

export async function nativeView(now = Date.now()): Promise<NativeView> {
    const [state, lan] = await Promise.all([readState(), getHostLanIp()]);
    for (const [mac, one] of memory.waiting)
        if (now - one.reading.seenAt > WAITING_TTL_MS) memory.waiting.delete(mac);
    return {
        lanAddress: lan,
        informUrl: lan && IPV4.test(lan) ? messages.informUrlFor(lan) : null,
        devices: state.devices.map((device) => {
            const reading = memory.readings.get(device.mac) ?? null;
            return {
                mac: device.mac,
                stage: device.adopted ? "adopted" : "adopting",
                online: reading !== null && now - reading.seenAt < OFFLINE_MS,
                reading,
                pending: memory.commands.get(device.mac) ?? null
            };
        }),
        waiting: [...memory.waiting.values()].filter(
            (one) =>
                !state.devices.some((device) => device.mac === one.reading.mac && !device.adopted)
        ),
        claims: state.claims.filter((one) => one.until > now).map((one) => one.address)
    };
}

export type InformCheck = "ok" | "unreachable" | "noAddress";

/**
 * Whether a device on the LAN reaches the inform endpoint: an empty POST to the
 * address devices are given, which the endpoint answers with its own marker.
 */
export async function checkInformRoute(fetcher: typeof fetch = fetch): Promise<InformCheck> {
    const lan = await getHostLanIp();
    if (!lan || !IPV4.test(lan)) return "noAddress";
    try {
        const answer = await fetcher(messages.informUrlFor(lan), {
            method: "POST",
            body: new Uint8Array(0),
            redirect: "manual",
            signal: AbortSignal.timeout(4_000)
        });
        return answer.headers.get(INFORM_MARKER) === "1" ? "ok" : "unreachable";
    } catch {
        return "unreachable";
    }
}

/** Set on every answer of the inform endpoint, so the check knows it reached it. */
export const INFORM_MARKER = "x-polaris-inform";
