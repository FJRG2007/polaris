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
import type { IncusEngine } from "./engine/incus";
import { isMoving } from "./move-store";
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
