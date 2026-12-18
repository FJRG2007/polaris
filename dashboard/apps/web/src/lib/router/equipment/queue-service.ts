/**
 * Reading and writing the queues of a RouterOS router: the smart queue on each
 * internet line and the simple queues an administrator writes. Applied like the
 * networks, behind the router's own two-minute undo. Server-only.
 */

import * as queues from "./queues";
import { randomBytes } from "node:crypto";
import type { Transport } from "./transport";
import { forgetClients } from "./clients/service";
import { EquipmentRefusal, findRouter, refusalFrom, routerOf } from "./service";
import { applyDesired, holdingRouter, type RouterApplyOutcome } from "./network-service";

async function readCurrent(router: ReturnType<typeof routerOf>) {
    const [types, simple] = await Promise.all([
        router.list(queues.TYPE),
        router.list(queues.SIMPLE)
    ]);
    return new Map([
        [queues.TYPE, types],
        [queues.SIMPLE, simple]
    ]);
}

/** Every simple queue on the router with its live rate, for the Queues panel. */
export async function readQueueRows(
    routerId: string,
    transport?: Transport
): Promise<queues.QueueRow[]> {
    const stored = await findRouter(routerId);
    try {
        return queues.readQueues(await routerOf(stored, transport).list(queues.SIMPLE));
    } catch (error) {
        throw refusalFrom(error);
    }
}

async function change(
    routerId: string,
    wanted: queues.QueueChange,
    transport?: Transport
): Promise<RouterApplyOutcome> {
    const stored = await findRouter(routerId);
    try {
        return await holdingRouter(routerId, async () => {
            const router = routerOf(stored, transport);
            const current = await readCurrent(router);
            if (queues.overLimit(current, wanted)) throw new EquipmentRefusal("limit");
            if (queues.nameTaken(current, wanted)) throw new EquipmentRefusal("nameTaken");
            let outcome: RouterApplyOutcome = "unchanged";
            for (const [index, phase] of queues.queuePhases(current, wanted).entries()) {
                const done = await applyDesired(
                    router,
                    phase,
                    () => routerOf(stored, transport, true),
                    index === 0 ? current : undefined
                );
                if (done === "applied") outcome = "applied";
            }
            return outcome;
        });
    } catch (error) {
        throw refusalFrom(error);
    } finally {
        forgetClients(routerId);
    }
}

/** Sets the smart queue of every line named, and takes it off the others. */
export async function saveSmart(input: unknown, transport?: Transport) {
    const parsed = queues.smartInputSchema.parse(input);
    return change(parsed.routerId, { kind: "smart", lines: parsed.lines }, transport);
}

/** Adds a queue, or changes the one with the same id. */
export async function saveCustom(input: unknown, transport?: Transport) {
    const parsed = queues.customQueueSchema.parse(input);
    const id = parsed.id ?? randomBytes(5).toString("hex");
    return change(parsed.routerId, { kind: "save", queue: { ...parsed, id } }, transport);
}

export async function removeCustom(input: unknown, transport?: Transport) {
    const parsed = queues.removeQueueSchema.parse(input);
    return change(parsed.routerId, { kind: "remove", id: parsed.id }, transport);
}
