/**
 * Everything done to a machine, each one written to its history with who asked.
 * The screens reach these through `service.ts`, which checks the session, and
 * the MCP tools through `mcp-tools.ts`, whose permission the host has checked:
 * nothing here checks one.
 *
 * Server-only.
 */

import * as life from "./life-store";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { APP_ID, forgetLicense } from "./store";
import type { Readable, Writable } from "node:stream";
import { BACKUP_COPY, type IncusEngine } from "./engine/incus";
import { isMoving } from "./move-store";
import { closeAll } from "./shares";
import { refuse, VmRefusal, withEngine } from "./reach";
import { catalogEntry, type CreateInput, type ResizeInput, type ScheduleInput } from "../model/catalog";
import { EngineError, type CreateInstance, type ExecResult, type InstanceSummary, type MachineFile, type PowerAction } from "./engine/types";

/** The machine an operation is about. */
export interface Target {
    readonly connectionId: string;
    readonly name: string;
}

/** Who asked: an account, or null when Polaris did it by itself. */
export type Actor = string | null;

const EVENTS: Readonly<Record<string, string>> = {
    create: "instance-created",
    copy: "instance-created",
    start: "instance-started",
    stop: "instance-stopped",
    pause: "instance-paused",
    resume: "instance-resumed",
    delete: "instance-deleted"
};

/** Tell automations and webhooks what happened to a machine. */
export async function announce(target: Target, event: string, about: Readonly<Record<string, string>>): Promise<void> {
    await host.automations
        .emitOwnAppEvent({
            app: APP_ID,
            name: `virtual-machines.${event}`,
            payload: { connectionId: target.connectionId, instance: target.name, ...about },
            key: `${target.connectionId}:${target.name}:${event}:${Date.now()}`,
            permission: `${APP_ID}.use`
        })
        .catch((caught: unknown) => console.error("polaris: a virtual-machines event was not sent:", caught instanceof Error ? caught.name : "error"));
}

/** Do one thing to a machine, keeping what it was, who asked and how it ended. */
async function recorded<T>(actor: Actor, target: Target, action: string, subject: string | null, work: (engine: IncusEngine) => Promise<T>, kind = ""): Promise<T> {
    // Between two servers, what is done to one of them would not reach the other.
    if (await isMoving(target.connectionId, target.name)) return refuse("errors.moving");
    const id = await life.startOperation({ connectionId: target.connectionId, instance: target.name, action, subject, actorId: actor });
    try {
        const result = await withEngine(target.connectionId, work);
        await life.finishOperation(id, null);
        const event = EVENTS[action];
        if (event) await announce(action === "copy" ? { ...target, name: subject! } : target, event, { kind });
        return result;
    } catch (caught) {
        const failure = caught instanceof EngineError ? caught.code : caught instanceof VmRefusal ? "refused" : "error";
        await life.finishOperation(id, failure).catch(() => {});
        await announce(target, "operation-failed", { action, reason: failure });
        throw caught;
    }
}

async function summary(engine: IncusEngine, name: string): Promise<InstanceSummary> {
    const found = (await engine.listInstances()).find((one) => one.name === name);
    if (!found) throw new EngineError("notFound");
    return found;
}

export async function create(actor: Actor, input: CreateInput): Promise<void> {
    const entry = catalogEntry(input.image);
    if (!entry || entry.unavailable) return refuse("errors.imageUnavailable");
    const request: CreateInstance = {
        name: input.name,
        kind: entry.family === "windows" ? "virtual-machine" : input.kind,
        source: entry.family === "windows" ? { kind: "iso", volume: input.isoVolume!, tpm: input.tpm } : { kind: "image", alias: entry.alias! },
        cpus: input.cpus,
        memoryMiB: input.memoryMiB,
        diskGiB: input.diskGiB,
        start: input.start
    };
    await recorded(actor, input, "create", entry.label, (engine) => engine.createInstance(request), request.kind);
}

export async function power(actor: Actor, target: Target, action: PowerAction, force: boolean): Promise<void> {
    await recorded(actor, target, action, null, async (engine) => {
        // A paused machine cannot answer a request to shut down.
        if ((action === "stop" || action === "restart") && (await summary(engine, target.name)).status === "Frozen") {
            await engine.power(target.name, "resume", false);
        }
        if (action === "start") return engine.start(target.name);
        // The setting that lets it move while it runs is only taken in at a start.
        if (action === "restart" && (await engine.couldMoveLive(target.name))) {
            await engine.power(target.name, "stop", force);
            return engine.start(target.name);
        }
        await engine.power(target.name, action, force);
    });
    // Paused by a person: it stays paused until a person says otherwise.
    if (action === "pause" || action === "stop") await life.releaseIdlePause(target.connectionId, target.name);
    else await life.touchIdle(target.connectionId, target.name);
}

/** Pause a machine nobody has used since `activeAt`, unless somebody just began to. */
export async function pauseIdle(target: Target, activeAt: Date): Promise<void> {
    if (!(await life.claimIdlePause(target.connectionId, target.name, activeAt))) return;
    try {
        await recorded(null, target, "pause", "idle", (engine) => engine.power(target.name, "pause", false));
    } catch (caught) {
        // Tried again after another whole wait, not every minute.
        await life.touchIdle(target.connectionId, target.name);
        throw caught;
    }
}

/**
 * Another machine from this one, or from one of its snapshots. A machine that
 * is on is copied from a snapshot taken for it, so the copy's disk is one
 * moment and not whatever changed while it was being read.
 */
export async function copy(actor: Actor, target: Target, to: string, snapshot: string | null): Promise<void> {
    await recorded(actor, target, "copy", to, async (engine) => {
        if (snapshot || (await summary(engine, target.name)).status === "Stopped") {
            await engine.copyInstance({ from: target.name, snapshot, to, start: true });
            return;
        }
        const taken = `polaris-copy-${randomBytes(4).toString("hex")}`;
        // Removed below; the expiry is for the copy Polaris does not live to finish.
        await engine.createSnapshot(target.name, taken, new Date(Date.now() + 24 * 60 * 60_000));
        try {
            await engine.copyInstance({ from: target.name, snapshot: taken, to, start: true });
        } finally {
            await engine.deleteSnapshot(target.name, taken).catch(() => {});
        }
    });
}

/** What a copy of a machine says of it, beside its disk and settings. */
export interface Kept {
    readonly running: boolean;
    readonly usedBytes: number | null;
    /** What a copy is given anew, and one put back takes from the original. */
    readonly config: Readonly<Record<string, string>>;
}

const hex = () => randomBytes(4).toString("hex");
const isAddress = (key: string) => /^volatile\.[^.]+\.hwaddr$/.test(key);
const isIdentity = (key: string) => isAddress(key) || key === "volatile.cloud-init.instance-id" || key === "boot.autostart";

/** The settings that make a machine itself on its network and to its own system. */
function identityOf(config: Readonly<Record<string, unknown>>): Record<string, string> {
    return Object.fromEntries(Object.entries(config).filter((entry): entry is [string, string] => isIdentity(entry[0]) && typeof entry[1] === "string"));
}

/** Refuse what the server has no room for: a full disk stops every machine on it. */
async function needRoom(engine: IncusEngine, bytes: (driver: string) => number): Promise<void> {
    const { driver, freeBytes } = await engine.room();
    if (freeBytes !== null && freeBytes < bytes(driver)) return refuse("errors.backupSpace");
}

/** The whole machine as one file, while it carries on. */
export async function copyOut(target: Target, to: Writable): Promise<Kept> {
    return recorded(null, target, "backup", null, async (engine) => {
        const [now, about] = [await summary(engine, target.name), await engine.definition(target.name)];
        const used = (await engine.usage(target.name).catch(() => null))?.diskBytes || null;
        const size = used ?? (now.diskGiB ?? 10) * 1024 ** 3;
        // On plain folders a snapshot and a copy are whole copies; elsewhere only the file is.
        await needRoom(engine, (driver) => size * (driver === "dir" ? 3 : 1));
        const [copy, taken] = [`${BACKUP_COPY}${hex()}`, `polaris-copy-${hex()}`];
        await engine.createSnapshot(target.name, taken, new Date(Date.now() + 24 * 60 * 60_000));
        try {
            await engine.copyInstance({ from: target.name, snapshot: taken, to: copy, start: false, config: { "boot.autostart": "false", "snapshots.schedule": "" } });
        } finally {
            await engine.deleteSnapshot(target.name, taken).catch(() => {});
        }
        try {
            await engine.exportTo(copy, to);
        } finally {
            await engine.deleteInstance(copy).catch(() => {});
        }
        const schedule = about.config["snapshots.schedule"];
        return {
            running: now.status !== "Stopped",
            usedBytes: size,
            config: { "boot.autostart": "", ...identityOf(about.config), ...(typeof schedule === "string" && { "snapshots.schedule": schedule }) }
        };
    });
}

/**
 * A machine back from its file. It is brought in under another name first, so the one
 * there is works until then; the two change places in seconds, and change back if the
 * one from the file does not start. The one there was is left off, under a name that
 * says so, for somebody to delete.
 */
export async function putBack(actor: Actor, target: Target, file: Readable, kept: Kept): Promise<void> {
    await recorded(actor, target, "backup-restore", null, async (engine) => {
        const before = (await engine.listInstances()).find((one) => one.name === target.name);
        if (kept.usedBytes) await needRoom(engine, () => kept.usedBytes! * 2);
        const settings = Object.fromEntries(Object.entries(kept.config).filter(([key]) => isIdentity(key) || key === "snapshots.schedule"));
        if (!before) {
            await engine.importFrom(target.name, file);
            await engine.configure(target.name, settings);
            if (kept.running) await engine.power(target.name, "start", false);
            return;
        }
        const stem = target.name.slice(0, 40).replace(/-+$/, "");
        const [arriving, aside] = [`${stem}-restored-${hex()}`, `${stem}-before-${hex()}`];
        await engine.importFrom(arriving, file);
        const old = identityOf((await engine.definition(target.name)).config);
        // Two machines may not have one address: the one set aside gets another if it is started.
        const without = { ...Object.fromEntries(Object.keys(old).filter(isAddress).map((key) => [key, ""])), "boot.autostart": "false" };
        const on = before.status !== "Stopped";
        const undo: (() => Promise<void>)[] = [];
        try {
            if (on) {
                undo.push(() => engine.power(target.name, "start", false));
                if (before.status === "Frozen") await engine.power(target.name, "resume", false);
                await engine.power(target.name, "stop", false).catch(() => engine.power(target.name, "stop", true));
            }
            await engine.rename(target.name, aside);
            undo.push(() => engine.rename(aside, target.name));
            await engine.configure(aside, without);
            undo.push(() => engine.configure(aside, { "boot.autostart": "", ...old }));
            await engine.rename(arriving, target.name);
            undo.push(() => engine.rename(target.name, arriving));
            await engine.configure(target.name, settings);
            undo.push(() => engine.configure(target.name, without));
            if (on) {
                undo.push(() => engine.power(target.name, "stop", true).catch(() => {}));
                await engine.power(target.name, "start", false);
            }
        } catch (caught) {
            for (const step of undo.reverse()) await step().catch((failed: unknown) => console.error("polaris: a machine was not left as it was:", failed instanceof EngineError ? failed.code : "error"));
            await engine.deleteInstance(arriving).catch(() => {});
            throw caught;
        }
    });
    await life.touchIdle(target.connectionId, target.name);
}

export async function resize(actor: Actor, input: ResizeInput): Promise<void> {
    await recorded(actor, input, "resize", null, async (engine) => {
        const now = await summary(engine, input.name);
        // A disk holds a file system laid out to its end: making it smaller cuts data off.
        if (now.diskGiB !== null && input.diskGiB < now.diskGiB) return refuse("errors.diskShrink");
        const diskGiB = now.diskGiB === null || input.diskGiB === now.diskGiB ? null : input.diskGiB;
        try {
            await engine.resize(input.name, { cpus: input.cpus, memoryMiB: input.memoryMiB, diskGiB });
        } catch (caught) {
            if (now.status !== "Stopped" && caught instanceof EngineError && caught.code === "refused") return refuse("errors.resizeRunning");
            throw caught;
        }
    });
}

export async function remove(actor: Actor, target: Target): Promise<void> {
    await recorded(actor, target, "delete", null, async (engine) => {
        const now = await summary(engine, target.name);
        // The engine deletes only what is off; the person already confirmed it goes.
        if (now.status !== "Stopped") await engine.power(target.name, "stop", true);
        await engine.deleteInstance(target.name);
    });
    await life.forgetIdle(target.connectionId, target.name);
    await forgetLicense(target.connectionId, target.name);
    await closeAll(actor, target);
}

export async function snapshot(actor: Actor, target: Target, name: string, action: "create" | "restore" | "delete"): Promise<void> {
    await recorded(actor, target, `snapshot-${action}`, name, (engine) =>
        action === "create" ? engine.createSnapshot(target.name, name) : action === "restore" ? engine.restoreSnapshot(target.name, name) : engine.deleteSnapshot(target.name, name)
    );
}

export async function schedule(actor: Actor, input: ScheduleInput): Promise<void> {
    await recorded(actor, input, "schedule", input.every, (engine) =>
        engine.setSchedule(input.name, input.every === "never" ? null : { every: input.every, keepDays: input.keepDays })
    );
}

// --- Working inside a machine -------------------------------------------------

/**
 * Before anything is done inside a machine: count it as in use, and bring it
 * back if it was paused for being idle. One somebody paused or stopped is left
 * as they left it, and says so.
 */
async function awake(engine: IncusEngine, target: Target): Promise<void> {
    const now = await summary(engine, target.name);
    if (now.status === "Frozen") {
        const idle = await life.findIdle(target.connectionId, target.name);
        if (!idle?.paused_at) return refuse("errors.paused");
        await engine.power(target.name, "resume", false);
    } else if (!now.running) return refuse("errors.notRunning");
    await life.touchIdle(target.connectionId, target.name);
}

export async function wake(target: Target): Promise<void> {
    await withEngine(target.connectionId, (engine) => awake(engine, target));
}

/** How long a command may take before it is ended, in seconds. */
export const COMMAND_SECONDS = { default: 60, max: 600 } as const;

/** Run one command line in the machine's own shell, as its administrator. */
export async function run(actor: Actor, target: Target, command: string, seconds: number): Promise<ExecResult> {
    // The command itself stays out of the history: it may carry a password.
    return recorded(actor, target, "command", null, async (engine) => {
        await awake(engine, target);
        try {
            return await engine.exec(target.name, { argv: ["timeout", "-k", "5", String(seconds), "sh", "-c", command] });
        } catch (caught) {
            if (caught instanceof EngineError && caught.code === "refused") return refuse("errors.noAgent");
            throw caught;
        } finally {
            await life.touchIdle(target.connectionId, target.name);
        }
    });
}

export async function readPath(target: Target, path: string): Promise<MachineFile> {
    return withEngine(target.connectionId, async (engine) => {
        await awake(engine, target);
        return engine.readPath(target.name, path).catch(fileProblem);
    });
}

export async function writeFile(actor: Actor, target: Target, path: string, content: Uint8Array): Promise<void> {
    await recorded(actor, target, "file-write", path.slice(-200), async (engine) => {
        await awake(engine, target);
        await engine.writeFile(target.name, path, content).catch(fileProblem);
    });
}

export async function deleteFile(actor: Actor, target: Target, path: string): Promise<void> {
    await recorded(actor, target, "file-delete", path.slice(-200), async (engine) => {
        await awake(engine, target);
        await engine.deleteFile(target.name, path).catch(fileProblem);
    });
}

async function fileProblem(caught: unknown): Promise<never> {
    if (caught instanceof EngineError && caught.code === "notFound") return refuse("errors.noFile");
    if (caught instanceof EngineError && caught.code === "refused") return refuse("errors.fileRefused");
    throw caught;
}
