/**
 * A machine's ports on addresses of their own. Polaris shares the port, as it does a
 * server's; what belongs here is the machine: at which address it answers now, that a
 * share goes on leading to it after it moves or gets another address, and that nothing
 * stays open to a machine that is gone.
 *
 * Only for machines on one of the reader's own servers: that server is where the
 * machine can be reached from.
 *
 * Server-only.
 */

import * as store from "./store";
import * as kept from "./share-store";
import { each } from "./each";
import { host } from "@polaris/app-host";
import type { Target } from "./machines";
import { ofConnection } from "./move-store";
import { engineFor, refuse, withEngine } from "./reach";

/** How long its server may not know a machine before what is shared of it is closed: one
 *  being put back from a backup has no name for a few seconds. */
const GONE_MS = 10 * 60_000;

export async function open(ownerId: string, target: Target, input: unknown): Promise<{ readonly error: string | null }> {
    const row = await store.findConnection(target.connectionId);
    if (!row) return refuse("errors.connectionGone");
    if (!row.host_id || row.host_owner_id !== ownerId) return refuse("errors.portsNotYours");
    if ((await ofConnection(target.connectionId)).some((one) => one.instance === target.name)) return refuse("errors.moving");
    const address = await withEngine(target.connectionId, (engine) => engine.address(target.name));
    if (!address) return refuse("errors.noAddress");
    const answer = await host.machinePorts.openPort({ hostId: row.host_id, address }, target.name, input);
    if ("error" in answer) return { error: answer.error };
    try {
        await kept.add({ share_id: answer.id, owner_id: ownerId, connection_id: target.connectionId, instance: target.name, host_id: row.host_id, address });
    } catch (caught) {
        // Nobody would close it when the machine goes.
        await host.machinePorts.closePort(ownerId, answer.id, null);
        throw caught;
    }
    return { error: null };
}

/** Close one. What is said when it could not be, or null. */
export async function close(actorId: string | null, row: kept.ShareRow): Promise<string | null> {
    const failure = await host.machinePorts.closePort(row.owner_id, row.share_id, actorId);
    if (failure === null) await kept.forget(row.share_id);
    return failure;
}

/** The machine was deleted. What cannot be closed now is closed by the minute's look. */
export async function closeAll(actorId: string | null, target: Target): Promise<void> {
    try {
        for (const row of await kept.list(target.connectionId, target.name)) await close(actorId, row);
    } catch (caught) {
        report("a port of a deleted machine is still open", caught);
    }
}

function report(what: string, caught: unknown): void {
    console.error(`polaris: ${what}:`, caught instanceof Error ? caught.name : "error");
}

/** Have every share lead to where its machine is, one connection's or all of them. */
export async function follow(connectionId?: string, now: () => number = Date.now): Promise<void> {
    const rows = await kept.list(connectionId);
    if (rows.length === 0) return;
    const alive = new Set(await host.machinePorts.openPorts(rows.map((row) => row.share_id)));
    const byConnection = new Map<string, kept.ShareRow[]>();
    for (const row of rows) {
        // Stopped from the list of shared ports, or it reached its end.
        if (!alive.has(row.share_id)) await kept.forget(row.share_id);
        else byConnection.set(row.connection_id, [...(byConnection.get(row.connection_id) ?? []), row]);
    }
    const connections = new Map((await store.listConnections()).map((row) => [row.id, row]));
    await each([...byConnection], async ([id, shares]) => {
        const connection = connections.get(id);
        if (!connection) {
            // Disconnected: nobody here knows where that machine is any more.
            for (const row of shares) await close(null, row);
            return;
        }
        const engine = await engineFor(connection);
        try {
            const machines = new Map((await engine.listInstances()).map((one) => [one.name, one]));
            const moving = new Set((await ofConnection(id)).map((one) => one.instance));
            const addresses = new Map<string, string | null>();
            for (const row of shares) {
                if (moving.has(row.instance)) continue;
                const machine = machines.get(row.instance);
                if (!machine) {
                    if (row.missing_since && now() - row.missing_since.getTime() > GONE_MS) await close(null, row);
                    else await kept.seen(row.share_id, false);
                    continue;
                }
                if (row.missing_since) await kept.seen(row.share_id, true);
                if (!machine.running || !connection.host_id) continue;
                if (!addresses.has(row.instance)) addresses.set(row.instance, await engine.address(row.instance));
                const address = addresses.get(row.instance);
                if (!address || (address === row.address && connection.host_id === row.host_id)) continue;
                try {
                    await host.machinePorts.followPort(row.owner_id, row.share_id, { hostId: connection.host_id, address });
                    await kept.placed(row.share_id, connection.host_id, address);
                } catch (caught) {
                    report("a shared port could not follow its machine", caught);
                }
            }
        } finally {
            engine.close();
        }
    });
}
