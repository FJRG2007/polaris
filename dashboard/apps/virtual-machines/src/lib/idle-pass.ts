/**
 * The minute's look at the machines set to pause when nobody uses them. Each
 * hypervisor is read once and on its own: one that does not answer holds up
 * nobody else's.
 *
 * Server-only.
 */

import * as store from "./store";
import { idleStep } from "./idle";
import { engineFor } from "./reach";
import * as life from "./life-store";
import { pauseIdle } from "./machines";
import { ofConnection } from "./move-store";

/** Hypervisors read at once, and machines read at once on each. */
const WIDTH = 6;

async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    const queue = [...items];
    await Promise.all(
        Array.from({ length: Math.min(WIDTH, queue.length) }, async () => {
            for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
                await work(item).catch((caught: unknown) =>
                    console.error("polaris: a machine could not be checked for use:", caught instanceof Error ? caught.name : "error")
                );
            }
        })
    );
}

export async function pauseUnused(now: () => Date = () => new Date()): Promise<void> {
    const byConnection = new Map<string, life.IdleRow[]>();
    for (const row of await life.listIdle()) byConnection.set(row.connection_id, [...(byConnection.get(row.connection_id) ?? []), row]);
    if (byConnection.size === 0) return;
    const connections = (await store.listConnections()).filter((row) => byConnection.has(row.id));
    await each(connections, async (connection) => {
        const engine = await engineFor(connection);
        try {
            const machines = new Map((await engine.listInstances()).map((one) => [one.name, one]));
            const moving = new Set((await ofConnection(connection.id)).map((one) => one.instance));
            await each(byConnection.get(connection.id)!, async (row) => {
                if (moving.has(row.instance)) return;
                const machine = machines.get(row.instance);
                // Deleted on the hypervisor itself.
                if (!machine) return life.forgetIdle(connection.id, row.instance);
                if (!machine.running) return;
                const usage = await engine.usage(row.instance);
                const reading = { at: now(), cpuSeconds: usage.cpuSeconds, networkBytes: usage.networkBytes };
                const last = row.read_at ? { at: row.read_at, cpuSeconds: row.cpu_seconds, networkBytes: row.network_bytes } : null;
                // Brought back on the hypervisor itself: somebody wants it on.
                const step = row.paused_at
                    ? { activeAt: reading.at, pause: false }
                    : idleStep({ last, activeAt: row.active_at }, reading, row.minutes);
                await life.recordReading(connection.id, row.instance, reading, step.activeAt);
                if (step.pause) await pauseIdle({ connectionId: connection.id, name: row.instance }, step.activeAt);
            });
        } finally {
            engine.close();
        }
    });
}
