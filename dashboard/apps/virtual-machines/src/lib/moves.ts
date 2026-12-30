/**
 * Moving a machine to another server, from the first check to the last trace of
 * it on the old one. The work goes on after the screen that asked is closed,
 * and every step is written down first: a move Polaris did not live to finish
 * is picked up by the minute's job, which finishes it when the machine already
 * runs on the new server and puts everything back when it does not.
 *
 * The rule all of it keeps: the machine is never on in both places, and the
 * original is only removed once the other one is there.
 *
 * Server-only.
 */

import * as life from "./life-store";
import * as moving from "./move-store";
import { announce, type Actor, type Target } from "./machines";
import type { IncusEngine } from "./engine/incus";
import { findConnection, moveLicense } from "./store";
import { follow } from "./shares";
import { refuse, withEngine } from "./reach";
import { list as listShares } from "./share-store";
import { EngineError, type InstanceSummary } from "./engine/types";
import { networksOf, planMove, type MoveMode, type MovePlan } from "./move-plan";

async function both<T>(from: string, to: string, work: (near: IncusEngine, far: IncusEngine) => Promise<T>): Promise<T> {
    if (from === to) return refuse("errors.moveSame");
    return withEngine(from, (near) => withEngine(to, (far) => work(near, far)));
}

async function find(engine: IncusEngine, name: string): Promise<InstanceSummary | null> {
    return (await engine.listInstances()).find((one) => one.name === name) ?? null;
}

async function check(near: IncusEngine, far: IncusEngine, name: string): Promise<MovePlan> {
    const machine = await near.definition(name);
    const networks = async (engine: IncusEngine) => new Map(await Promise.all(networksOf(machine).map(async (one) => [one, await engine.network(one)] as const)));
    const [here, there, nearNetworks, farNetworks, instances, profiles, freeMemoryMiB, now] = await Promise.all([
        near.server(),
        far.server(),
        networks(near),
        networks(far),
        far.listInstances(),
        far.profiles(),
        far.freeMemoryMiB().catch(() => null),
        find(near, name)
    ]);
    return planMove(
        machine,
        now?.memoryMiB ?? null,
        { extensions: here.extensions, networks: nearNetworks },
        { extensions: there.extensions, instances: instances.map((one) => one.name), profiles, networks: farNetworks, freeMemoryMiB }
    );
}

export async function plan(target: Target, to: string): Promise<MovePlan> {
    const [found, cut] = await Promise.all([both(target.connectionId, to, (near, far) => check(near, far, target.name)), leavesPorts(target, to)]);
    return cut ? { ...found, problems: [...found.problems, "ports"] } : found;
}

/** Whether a port shared of it could not follow: Polaris reaches a machine through the
 *  server it is on, which has to be one of whoever shared the port. */
async function leavesPorts(target: Target, to: string): Promise<boolean> {
    const [shares, destination] = await Promise.all([listShares(target.connectionId, target.name), findConnection(to)]);
    return shares.some((one) => !destination?.host_id || destination.host_owner_id !== one.owner_id);
}

/**
 * Start a move, once it is known to be possible and to go the way that was
 * agreed to: one that was going to keep running and no longer can is refused,
 * never quietly stopped.
 */
export async function start(actor: Actor, target: Target, to: string, agreed: MoveMode): Promise<void> {
    const decided = await plan(target, to);
    if (decided.problems.length > 0) return refuse(`move.problems.${decided.problems[0]!}`);
    if (decided.mode !== agreed) return refuse("errors.moveChanged");
    const destination = await findConnection(to);
    if (!destination) return refuse("errors.connectionGone");
    const id = await life.startOperation({ connectionId: target.connectionId, instance: target.name, action: "move", subject: destination.name, actorId: actor });
    if (!(await moving.claim({ id, from: target.connectionId, to, instance: target.name, mode: agreed }))) {
        await life.finishOperation(id, "conflict");
        return refuse("errors.moving");
    }
    void carry(id, target, to, decided);
}

/** How often a move says it is still going, and how long its silence means it is not. */
const BEAT_MS = 10_000;

async function carry(id: string, target: Target, to: string, decided: MovePlan): Promise<void> {
    let bytes = 0;
    const beat = setInterval(() => void moving.beat(id, bytes).catch(() => {}), BEAT_MS);
    const count = (more: number) => {
        bytes += more;
    };
    try {
        const failure = await both(target.connectionId, to, async (near, far) => {
            try {
                await transfer(id, near, far, target.name, decided, count);
            } catch (caught) {
                report("a machine's move failed", caught);
                if ((await resolve(near, far, target.name, decided.mode)) === "back") return caught instanceof EngineError ? caught.code : "error";
            }
            await moving.stage(id, "cleaning");
            await clean(near, target.name);
            return null;
        });
        if (failure) await undone(id, target, failure);
        else await settle(id, target, to);
    } catch (caught) {
        // A server stopped answering, so nobody knows where the machine is: the
        // row stays, and the minute's job finds out once both answer again.
        report("a move is left to be finished", caught);
    } finally {
        clearInterval(beat);
    }
}

function report(what: string, caught: unknown): void {
    console.error(`polaris: ${what}:`, caught instanceof EngineError ? `${caught.code} ${caught.detail}` : caught instanceof Error ? caught.name : "error");
}

async function transfer(id: string, near: IncusEngine, far: IncusEngine, name: string, decided: MovePlan, count: (bytes: number) => void): Promise<void> {
    const { mode, without } = decided;
    if (mode === "live") await near.moveTo(far, name, { live: true, whileRunning: false, refresh: false, without }, count);
    else {
        if (mode === "short") {
            await near.moveTo(far, name, { live: false, whileRunning: true, refresh: false, without }, count);
            await moving.stage(id, "stopping");
            await near.power(name, "stop", false).catch(() => near.power(name, "stop", true));
        }
        await near.moveTo(far, name, { live: false, whileRunning: false, refresh: mode === "short", without }, count);
        if (mode === "short") await far.start(name);
    }
    const there = await find(far, name);
    if (!there || (mode !== "off" && !there.running)) throw new EngineError("refused", "not there after the move");
}

/**
 * Where a move that was cut short left the machine. `there` when it runs on the
 * new server and not here; otherwise what arrived is removed and the original
 * is left as it was, which is `back`.
 */
async function resolve(near: IncusEngine, far: IncusEngine, name: string, mode: MoveMode): Promise<"there" | "back"> {
    const [here, there] = [await find(near, name), await find(far, name)];
    if (there && (!here || (mode !== "off" && there.running && !here.running))) return "there";
    if (!here) throw new EngineError("notFound", "on neither server");
    if (there) {
        if (there.status !== "Stopped") await far.power(name, "stop", true);
        await far.deleteInstance(name);
    }
    if (mode !== "off" && !here.running) await near.power(name, here.status === "Frozen" ? "resume" : "start", false);
    return "back";
}

/** Remove the original, off by now or paused with the other one running. */
async function clean(near: IncusEngine, name: string): Promise<void> {
    const left = await find(near, name);
    if (!left) return;
    // Somebody turned it on again on its own server: theirs to decide.
    if (left.running) throw new EngineError("conflict", "the original is running again");
    if (left.status !== "Stopped") await near.power(name, "stop", true);
    await near.deleteInstance(name);
}

/** What Polaris keeps beside the machine goes with it, its history included. */
async function settle(id: string, target: Target, to: string): Promise<void> {
    await life.finishOperation(id, null);
    await life.moveMachine(target.connectionId, target.name, to);
    await moveLicense(target.connectionId, target.name, to);
    await moving.end(id);
    // What is shared of it leads there at once; the minute's look tries again if it cannot.
    await follow(to).catch((caught: unknown) => report("shared ports wait to follow a machine", caught));
    await announce({ ...target, connectionId: to }, "instance-moved", { from: target.connectionId });
}

async function undone(id: string, target: Target, failure: string): Promise<void> {
    await life.finishOperation(id, failure);
    await moving.end(id);
    await announce(target, "operation-failed", { action: "move", reason: failure });
}

/** Finish or undo the moves nobody is carrying any more. */
export async function recover(): Promise<void> {
    for (const row of await moving.claimSilent()) {
        const name = row.instance;
        try {
            const where = await both(row.from_connection, row.to_connection, async (near, far) => {
                if (row.stage !== "cleaning" && (await resolve(near, far, name, row.mode)) === "back") return "back";
                await moving.stage(row.id, "cleaning");
                await clean(near, name);
                return "there";
            });
            if (where === "there") await settle(row.id, { connectionId: row.from_connection, name }, row.to_connection);
            else await undone(row.id, { connectionId: row.from_connection, name }, "interrupted");
        } catch (caught) {
            report("an interrupted move waits", caught);
            // Nothing is removed, and the history says it did not end well.
            if (caught instanceof EngineError && (caught.code === "conflict" || caught.code === "notFound")) await undone(row.id, { connectionId: row.from_connection, name }, caught.code);
        }
    }
}
