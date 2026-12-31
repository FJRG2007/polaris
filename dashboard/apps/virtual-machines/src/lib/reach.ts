/**
 * How a hypervisor is reached, whatever is asked of it: the way to its API,
 * its engine, and the refusals that are already a sentence for the reader. No
 * permission is checked here; every caller has made its own check.
 *
 * Server-only.
 */

import { vmT } from "./i18n";
import * as store from "./store";
import { openSecret } from "./secrets";
import { host } from "@polaris/app-host";
import { IncusEngine } from "./engine/incus";
import { connect as tcpConnect } from "node:net";
import type { Connect } from "./engine/incus-transport";
import { forwardOut, openSshClient, type Client } from "@polaris/ssh";

/** A refusal whose message is already a sentence for the reader. */
export class VmRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "VmRefusal";
    }
}

export async function refuse(key: Parameters<Awaited<ReturnType<typeof vmT>>>[0]): Promise<never> {
    throw new VmRefusal((await vmT())(key));
}

type SshConnection = Awaited<ReturnType<typeof host.hostService.getHostConnection>>;

export async function openSsh(connection: SshConnection): Promise<Client> {
    return openSshClient({
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        pinnedHostKey: connection.hostKey
    });
}

export function tcp(address: string, port: number): Connect {
    return () =>
        new Promise((resolve, reject) => {
            const socket = tcpConnect({ host: address, port });
            socket.once("connect", () => resolve(socket));
            socket.once("error", reject);
        });
}

/** The way to a connection's API: its server's SSH session, opened on first use, or TCP. */
async function routeFor(row: Pick<store.ConnectionRow, "address" | "port" | "host_id" | "host_owner_id">): Promise<{ connect: Connect; close: () => void }> {
    if (!row.host_id || !row.host_owner_id) return { connect: tcp(row.address, row.port), close: () => {} };
    const connection = await host.hostService.getHostConnection(row.host_id, row.host_owner_id).catch(() => null);
    if (!connection) return refuse("errors.serverGone");
    let client: Promise<Client> | null = null;
    return {
        connect: async () => forwardOut(await (client ??= openSsh(connection!)), row.address, row.port),
        close: () => void client?.then((open) => open.end()).catch(() => {})
    };
}

/** A connection's engine. No permission check: every caller has made its own. */
export async function engineFor(row: store.ConnectionRow): Promise<IncusEngine> {
    const keyPem = await openSecret(row.client_key_sealed);
    if (!keyPem) return refuse("errors.keyLost");
    const route = await routeFor(row);
    return new IncusEngine({
        connect: route.connect,
        identity: { certificatePem: row.client_certificate, keyPem, serverFingerprint: row.server_fingerprint },
        project: row.project,
        pool: row.storage_pool,
        onClose: route.close
    });
}

export async function withEngine<T>(connectionId: string, work: (engine: IncusEngine, row: store.ConnectionRow) => Promise<T>): Promise<T> {
    const row = await store.findConnection(connectionId);
    if (!row) return refuse("errors.connectionGone");
    const engine = await engineFor(row);
    try {
        return await work(engine, row);
    } finally {
        engine.close();
    }
}
