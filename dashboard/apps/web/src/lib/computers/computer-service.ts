/**
 * The computers a person has paired with Polaris, from pairing to revoking.
 *
 * **Pairing reuses the device sign-in's storage and code** (`CliAuthorization`,
 * `lib/device-code.ts`): Polaris open in the desktop app, signed in to an
 * account that may start sessions, opens an already-approved request of kind
 * `runner` naming that account and hands its short code straight to the app
 * (`components/polar/computers/computer-auto-pair.tsx`); nobody presses
 * anything. The runner sends that code to `POST /api/computers/pair` and is
 * handed its credential once. The request is spent by that collection, expires
 * after `PAIR_TTL_MS`, and the route is rate limited per address, so a short
 * code is not a guessable credential.
 *
 * **A computer pairing itself again lands on its own row.** The app's window
 * keeps a random key for this Polaris (`deviceKey`, carried on the request's
 * `deviceId`); a claim with a key its owner already has refreshes that row's
 * credential instead of adding a computer, and one its owner turned off is
 * refused, so turning a computer off sticks.
 *
 * **The credential is the runner's own**, not an API key: it reaches the
 * runner socket and nothing else, is stored only as a SHA-256 hash, belongs to
 * one person, and dies when they revoke the computer (which also closes its
 * socket wherever it is).
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { randomBytes } from "node:crypto";
import { newUserCode } from "@/lib/device-code";
import { relayNode, sendToRunner } from "./computer-commands";
import { generateToken, hashToken } from "@polaris/core/tokens";

/** How long a pairing code waits for its computer. */
export const PAIR_TTL_MS = 10 * 60_000;

/** A runner is online while its socket is held and it was heard from within
 *  the heartbeat timeout plus some slack for the write. */
export const ONLINE_GRACE_MS = core.RUNNER_LIMITS.heartbeatTimeoutMs + 15_000;

/** How many computers one person may pair. */
export const MAX_COMPUTERS = 20;

/** How often a heartbeat is written down. Every one would be a write per
 *  runner every twenty seconds for a timestamp nobody reads that finely. */
const SEEN_WRITE_MS = 30_000;

/** A computer's name, as typed or as the runner reported its hostname. */
export const computerNameSchema = z.string().trim().min(1).max(60);

export interface ComputerView {
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
    readonly lastSeenAt: string | null;
    readonly platform: string | null;
    readonly osRelease: string | null;
    readonly runnerVersion: string | null;
    readonly clis: ReadonlyArray<{ id: string; version: string; signedIn: string }>;
    readonly tokenHint: string;
    readonly createdAt: string;
    /** Turned off by its owner: listed, never online, never paired again. */
    readonly off: boolean;
    /** What it serves of local models (`local-models`); null on a runner
     *  without the feature. */
    readonly localModels: LocalModelsView | null;
    /** Whether its runner starts Polaris's own agent (`native-agent`). */
    readonly nativeAgent: boolean;
}

export interface LocalModelsView {
    readonly lanHosts: readonly string[];
    readonly servers: ReadonlyArray<{ server: string; host: string; models: number }>;
    /** Installing models from here (`local-install`); null on a runner
     *  without the feature. */
    readonly install: LocalInstallView | null;
}

export interface LocalInstallView {
    /** Null until the runner has measured its computer. */
    readonly hardware: core.LocalHardware | null;
    /** The runtime Polaris installed here; null when it did not (one the
     *  person runs on their own still serves `installed`). */
    readonly runtime: { readonly version: string; readonly running: boolean } | null;
    readonly jobs: readonly core.LocalJob[];
    /** The tags this computer's own Ollama lists. */
    readonly installed: readonly string[];
    /** Whether its runner pulls Hub GGUF files and checks them (`hf-pull`); absent means it does not. */
    readonly hfPull?: boolean;
    /** Loaded models and load settings; null or absent on a desktop without `local-engine`. */
    readonly engine?: core.LocalEngineState | null;
}

/** A runner's stored capabilities as the screen shows its local models. Pure. */
export function localModelsOf(raw: unknown): LocalModelsView | null {
    if (!core.runnerHasFeature(raw as { features?: string[] } | null, "local-models")) return null;
    const source = raw as { localModels?: unknown; lanHosts?: unknown };
    const served = core.runnerCapabilitiesSchema.shape.localModels.safeParse(source.localModels);
    const hosts = core.runnerCapabilitiesSchema.shape.lanHosts.safeParse(source.lanHosts);
    const list = served.success ? (served.data ?? []) : [];
    return {
        lanHosts: hosts.success ? (hosts.data ?? []) : [],
        servers: list.map((one) => ({
            server: one.server,
            host: one.host,
            models: one.models.length
        })),
        install: localInstallOf(raw, list)
    };
}

function engineField(raw: unknown): { engine?: core.LocalEngineState } {
    const engine = localEngineOf(raw);
    return engine ? { engine } : {};
}

/** A runner's engine state, when it announces the feature and reads. Pure. */
export function localEngineOf(raw: unknown): core.LocalEngineState | null {
    if (!core.runnerHasFeature(raw as { features?: string[] } | null, "local-engine")) return null;
    const read = core.localEngineSchema.safeParse((raw as { localEngine?: unknown }).localEngine);
    return read.success ? read.data : null;
}

/** What the screen needs to install models on this computer, or null when its
 *  runner cannot. Every field is read on its own, so one bad field costs only
 *  itself. Pure. */
function localInstallOf(
    raw: unknown,
    served: NonNullable<core.RunnerCapabilities["localModels"]>
): LocalInstallView | null {
    if (!core.runnerHasFeature(raw as { features?: string[] } | null, "local-install")) return null;
    const source = raw as { hardware?: unknown; localRuntime?: unknown; localJobs?: unknown };
    const shape = core.runnerCapabilitiesSchema.shape;
    const hardware = shape.hardware.safeParse(source.hardware);
    const runtime = shape.localRuntime.safeParse(source.localRuntime);
    const jobs = shape.localJobs.safeParse(source.localJobs);
    return {
        hardware: hardware.success ? (hardware.data ?? null) : null,
        runtime: runtime.success ? (runtime.data ?? null) : null,
        jobs: jobs.success ? (jobs.data ?? []) : [],
        installed: served
            .filter((one) => one.server === "ollama" && one.host === "loopback")
            .flatMap((one) => one.models.map((model) => model.id)),
        hfPull: core.runnerHasFeature(raw as { features?: string[] } | null, "hf-pull"),
        ...engineField(raw)
    };
}

/** The processor of one of this person's computers, as its runner said it. */
export async function computerArch(userId: string, id: string): Promise<string> {
    const row = await prisma.agentRunner.findFirst({
        where: { id, userId },
        select: { capabilities: true }
    });
    const arch = (row?.capabilities as { os?: { arch?: unknown } } | null)?.os?.arch;
    return typeof arch === "string" ? arch : "";
}

export function isOnline(
    row: { relayNode: string | null; lastSeenAt: Date | null },
    now: number = Date.now()
): boolean {
    return Boolean(
        row.relayNode && row.lastSeenAt && now - row.lastSeenAt.getTime() <= ONLINE_GRACE_MS
    );
}

function clisOf(raw: unknown): ComputerView["clis"] {
    const parsed = core.runnerCapabilitiesSchema.shape.clis.safeParse(
        (raw as { clis?: unknown } | null)?.clis
    );
    return parsed.success
        ? parsed.data.map(({ id, version, signedIn }) => ({ id, version, signedIn }))
        : [];
}

const VIEW_SELECT = {
    id: true,
    name: true,
    relayNode: true,
    lastSeenAt: true,
    platform: true,
    osRelease: true,
    runnerVersion: true,
    capabilities: true,
    tokenHint: true,
    createdAt: true,
    disabledAt: true
} as const;

/** The key the desktop app keeps for this Polaris: random, URL-safe. */
export const deviceKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** Open a pairing code for this person, for the computer with this key when
 *  one is given. One open code per person: opening another replaces it. */
export async function openPairing(
    userId: string,
    options: {
        readonly deviceKey?: string | null;
        readonly random?: (size: number) => Uint8Array;
        readonly now?: Date;
    } = {}
): Promise<{ code: string; expiresAt: Date } | null> {
    const random = options.random ?? ((size: number) => randomBytes(size));
    const now = options.now ?? new Date();
    await prisma.cliAuthorization.deleteMany({ where: { expiresAt: { lt: now } } });
    await prisma.cliAuthorization.deleteMany({ where: { userId, kind: "runner" } });
    const expiresAt = new Date(now.getTime() + PAIR_TTL_MS);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = newUserCode(random);
        try {
            await prisma.cliAuthorization.create({
                data: {
                    codeHash: hashToken(generateToken()),
                    userCode: code,
                    status: "approved",
                    userId,
                    deviceName: "",
                    clientVersion: null,
                    scopes: "[]",
                    kind: "runner",
                    deviceId: options.deviceKey ?? null,
                    expiresAt
                }
            });
            return { code, expiresAt };
        } catch (caught) {
            if ((caught as { code?: string } | null)?.code !== "P2002") throw caught;
        }
    }
    return null;
}

/**
 * A runner presenting a pairing code. Returns its credential exactly once, or
 * null for a code that is wrong, spent, expired, or whose owner can no longer
 * sign in.
 */
export async function claimPairing(input: {
    readonly code: string;
    readonly name: string;
    readonly now?: Date;
}): Promise<{ runnerId: string; token: string; userId: string } | null> {
    const now = input.now ?? new Date();
    const row = await prisma.cliAuthorization.findUnique({ where: { userCode: input.code } });
    if (
        !row ||
        row.kind !== "runner" ||
        row.status !== "approved" ||
        !row.userId ||
        row.expiresAt <= now
    )
        return null;
    // Spent before anything is minted: two runners racing on one code must not
    // both walk away with a credential.
    const spent = await prisma.cliAuthorization.deleteMany({
        where: { id: row.id, kind: "runner" }
    });
    if (spent.count === 0) return null;
    const owner = await prisma.user.findUnique({
        where: { id: row.userId },
        select: { id: true, bannedAt: true, disabledAt: true }
    });
    if (!owner || owner.bannedAt || owner.disabledAt) return null;
    const token = `plr_run_${generateToken()}`;
    const deviceKey =
        row.deviceId && deviceKeySchema.safeParse(row.deviceId).success ? row.deviceId : null;
    const known = deviceKey
        ? await prisma.agentRunner.findFirst({
              where: { userId: owner.id, deviceKey },
              select: { id: true, disabledAt: true }
          })
        : null;
    if (known) {
        if (known.disabledAt) return null;
        // The same computer pairing again: a new credential on its own row, and
        // whatever still held the old one is let go.
        await sendToRunner(known.id, { type: "close" });
        await prisma.agentRunner.updateMany({
            where: { id: known.id, userId: owner.id, disabledAt: null },
            data: { tokenHash: hashToken(token), tokenHint: token.slice(-4) }
        });
        return { runnerId: known.id, token, userId: owner.id };
    }
    const held = await prisma.agentRunner.count({ where: { userId: owner.id } });
    if (held >= MAX_COMPUTERS) return null;
    const created = await prisma.agentRunner.create({
        data: {
            userId: owner.id,
            name: input.name,
            tokenHash: hashToken(token),
            tokenHint: token.slice(-4),
            deviceKey
        },
        select: { id: true }
    });
    return { runnerId: created.id, token, userId: owner.id };
}

/** The runner a credential belongs to, while its owner may still sign in. */
export async function authenticateRunner(token: string): Promise<core.RunnerIdentity | null> {
    if (!token || token.length > 200) return null;
    const row = await prisma.agentRunner.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
            id: true,
            userId: true,
            disabledAt: true,
            user: { select: { bannedAt: true, disabledAt: true } }
        }
    });
    if (!row || row.disabledAt || row.user.bannedAt || row.user.disabledAt) return null;
    return { runnerId: row.id, userId: row.userId };
}

/** The sidecar on this node took or lost a runner's socket. Going offline
 *  only clears a row this node still holds, so a runner that moved to another
 *  node is not marked offline by the old one. */
export async function recordPresence(
    runnerId: string,
    online: boolean,
    now = new Date()
): Promise<void> {
    const node = relayNode();
    if (online) {
        await prisma.agentRunner.updateMany({
            where: { id: runnerId },
            data: { relayNode: node, connectedAt: now, lastSeenAt: now }
        });
        return;
    }
    await prisma.agentRunner.updateMany({
        where: { id: runnerId, relayNode: node },
        data: { relayNode: null, connectedAt: null, lastSeenAt: now }
    });
}

/** A heartbeat: written down at most every `SEEN_WRITE_MS`. */
export async function recordSeen(runnerId: string, now = new Date()): Promise<void> {
    await prisma.agentRunner.updateMany({
        where: {
            id: runnerId,
            OR: [
                { lastSeenAt: null },
                { lastSeenAt: { lt: new Date(now.getTime() - SEEN_WRITE_MS) } }
            ]
        },
        data: { lastSeenAt: now, relayNode: relayNode() }
    });
}

export async function recordHello(runnerId: string, runnerVersion: string): Promise<void> {
    await prisma.agentRunner.updateMany({ where: { id: runnerId }, data: { runnerVersion } });
}

export async function recordCapabilities(
    runnerId: string,
    capabilities: core.RunnerCapabilities
): Promise<void> {
    const { v: _version, type: _type, ...stored } = capabilities;
    await prisma.agentRunner.updateMany({
        where: { id: runnerId },
        data: {
            platform: capabilities.os.platform,
            osRelease: capabilities.os.release,
            arch: capabilities.os.arch,
            capabilities: stored as object,
            lastSeenAt: new Date()
        }
    });
}

export async function listComputers(userId: string, now = Date.now()): Promise<ComputerView[]> {
    const rows = await prisma.agentRunner.findMany({
        where: { userId },
        select: VIEW_SELECT,
        orderBy: { createdAt: "asc" },
        take: MAX_COMPUTERS
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        online: !row.disabledAt && isOnline(row, now),
        off: Boolean(row.disabledAt),
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        platform: row.platform,
        osRelease: row.osRelease,
        runnerVersion: row.runnerVersion,
        clis: clisOf(row.capabilities),
        tokenHint: row.tokenHint,
        createdAt: row.createdAt.toISOString(),
        localModels: localModelsOf(row.capabilities),
        nativeAgent: runsNativeAgent(row.capabilities)
    }));
}

export async function renameComputer(userId: string, id: string, name: string): Promise<boolean> {
    const renamed = await prisma.agentRunner.updateMany({ where: { id, userId }, data: { name } });
    return renamed.count > 0;
}

/** Forget a computer: its credential stops working at once and its socket is
 *  closed wherever it is. Its finished sessions stay readable. */
export async function revokeComputer(userId: string, id: string): Promise<boolean> {
    const row = await prisma.agentRunner.findFirst({ where: { id, userId }, select: { id: true } });
    if (!row) return false;
    // Closed while the row still says where the socket is.
    await sendToRunner(id, { type: "close" });
    await prisma.agentRunner.deleteMany({ where: { id, userId } });
    return true;
}

/** Turn a computer off (its credential is refused, its socket closed, and it
 *  does not pair itself again) or back on (it pairs itself the next time the
 *  desktop app is open there). */
export async function setComputerOff(
    userId: string,
    id: string,
    off: boolean,
    now = new Date()
): Promise<boolean> {
    const changed = await prisma.agentRunner.updateMany({
        where: { id, userId },
        data: { disabledAt: off ? now : null }
    });
    if (changed.count === 0) return false;
    if (off) await sendToRunner(id, { type: "close" });
    return true;
}

/** Whether the computer with this key may pair itself for this person: not
 *  when they turned it off. */
export async function mayAutoPair(userId: string, deviceKey: string): Promise<boolean> {
    const row = await prisma.agentRunner.findFirst({
        where: { userId, deviceKey },
        select: { disabledAt: true }
    });
    return !row?.disabledAt;
}

/** Note the key of a computer paired before keys were kept, so turning it
 *  off sticks. Only on the caller's own row and only while it has none; a key
 *  already on another row of theirs leaves this one as it was. */
export async function adoptDeviceKey(
    userId: string,
    runnerId: string,
    deviceKey: string
): Promise<void> {
    try {
        await prisma.agentRunner.updateMany({
            where: { id: runnerId, userId, deviceKey: null },
            data: { deviceKey }
        });
    } catch (caught) {
        if ((caught as { code?: string } | null)?.code !== "P2002") throw caught;
    }
}

/** The person's computer a session would run on, if it is theirs, and
 *  whether it is online right now. */
export async function computerFor(
    userId: string,
    runnerId: string
): Promise<{ id: string; name: string; online: boolean; nativeAgent: boolean } | null> {
    const row = await prisma.agentRunner.findFirst({
        where: { id: runnerId, userId },
        select: {
            id: true,
            name: true,
            relayNode: true,
            lastSeenAt: true,
            capabilities: true,
            disabledAt: true
        }
    });
    return row
        ? {
              id: row.id,
              name: row.name,
              online: !row.disabledAt && isOnline(row),
              nativeAgent: runsNativeAgent(row.capabilities)
          }
        : null;
}

/** Whether a runner's stored capabilities say it starts Polaris's own agent
 *  (`native-agent`); an older desktop app does not. Pure. */
export function runsNativeAgent(raw: unknown): boolean {
    return core.runnerHasFeature(raw as { features?: string[] } | null, "native-agent");
}
