/**
 * Copying a database saved in Databases - one Polaris does not run - out to a
 * file, and a file back into it.
 *
 * The engine's own tools do the work, in a container of the engine's image that
 * lives as long as the one job (`database-external` in core says which image and
 * what is run). It runs on Polaris's own machine, because that is where the
 * connection is opened from: with the person's access, the address rules judged
 * again, the SSH keys that were pinned and the certificate checked the way the
 * connection says.
 *
 * A database behind SSH is reachable from the dashboard alone, so the tunnel is
 * opened here and served on the network the two share, to that one container's
 * address (`relay.ts`). Nothing else on the network is let in, and the tunnel
 * closes with the job.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { Readable } from "node:stream";
import { rootCertificates } from "node:tls";
import { networkInterfaces } from "node:os";
import { createWriteStream } from "node:fs";
import { versionAt } from "@/lib/data/browser";
import { pipeline } from "node:stream/promises";
import type { DataAddress } from "@/lib/data/driver";
import * as staging from "@/lib/backups/sources/types";
import { containerNetworks, sharedNetwork } from "./relay";
import { openTunnel, TunnelError } from "@/lib/data/tunnel";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { shortHash, type ComposeSpec, type RuntimePorts } from "@polaris/deploy";
import { getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import { addressOf, DataConnectionError } from "@/lib/data/connections";
import { DatabaseOperationError, runStep, stageInto, unstage } from "./ops";

/** Told as a copy moves on: the step, and how many bytes have arrived. */
export interface SavedCopyWatch {
    step?(text: string): Promise<void> | void;
    progress?(done: number, total?: number | null): Promise<void> | void;
}

/** Longest a job's container waits around if the dashboard dies beside it. */
const LIFETIME_S = 24 * 3600;

const WORK_DIR = "/tmp/polaris";

/** The container one copy runs in. Named after the connection and what is being
 *  done, so a job that died left nothing the next one does not clear first. */
export function clientSpec(name: string, image: string, network: string): ComposeSpec {
    return {
        project: name,
        services: [
            {
                name,
                image,
                // The image's own entrypoint would start a database server.
                entrypoint: ["sleep"],
                command: [String(LIFETIME_S)],
                env: {},
                ports: [],
                volumes: [],
                labels: {},
                networks: [network],
                restart: "no"
            }
        ],
        volumes: [],
        networks: [network]
    };
}

/** A saved connection opened for a copy: what it is and the tools to use. */
interface Opened {
    readonly name: string;
    readonly address: DataAddress;
    readonly tools: core.ClientTools;
}

/** Read the connection as its owner reads it in Databases, and ask the server
 *  what it is. */
async function open(userId: string, connectionId: string): Promise<Opened> {
    const row = await prisma.dataConnection.findFirst({
        where: { id: connectionId, ownerId: userId, managedDatabaseId: null },
        select: { name: true }
    });
    if (!row) throw new DatabaseOperationError("That connection is not there any more.");
    try {
        const address = await addressOf(userId, connectionId, false);
        const engine = address.engine as core.ClientEngine;
        if (engine !== "redis" && !address.database)
            throw new DatabaseOperationError(
                `${row.name} names no database to copy. Set one on the connection in Databases.`
            );
        const refusal = core.clientRefusal({ engine, tls: { mode: address.tls.mode, ca: null, cert: null, key: null } });
        if (refusal) throw new DatabaseOperationError(refusal);
        const said = await versionAt(address);
        const tools = core.clientTools(engine, said);
        if (!tools)
            throw new DatabaseOperationError(
                `${row.name} did not say which version it is, so there are no tools to copy it with.`
            );
        return { name: row.name, address, tools };
    } catch (error) {
        throw readable(error, `${row.name} could not be opened.`);
    }
}

/** A refusal written for the reader, said as itself; anything else is logged
 *  and replaced, because it can name internals and addresses. */
function readable(error: unknown, fallback: string): DatabaseOperationError {
    if (error instanceof DatabaseOperationError) return error;
    if (error instanceof DataConnectionError || error instanceof TunnelError)
        return new DatabaseOperationError(error.message);
    console.error("database: a saved connection could not be opened for a copy:", error);
    return new DatabaseOperationError(fallback);
}

/** Put small text (a certificate, a key) in a file only root can read. */
async function putText(ports: RuntimePorts, box: string, path: string, text: string): Promise<void> {
    const body = Buffer.from(`${text.trim()}\n`, "utf8");
    if (!ports.writeFile)
        throw new DatabaseOperationError(
            "This server cannot receive files yet. Update Polaris and try again."
        );
    await ports.writeFile(box, path, Readable.from([body]), body.length);
    await runStep(ports, box, {
        argv: ["chmod", "600", path],
        describe: "Preparing the certificate"
    });
}

/** Jobs under way, by the container they run in. A second one on the same
 *  connection waits its turn instead of clearing the first one's container. */
const turns = new Map<string, Promise<unknown>>();

function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const mine = (turns.get(key) ?? Promise.resolve()).then(work, work);
    const settled = mine.catch(() => undefined).then(() => {
        if (turns.get(key) === settled) turns.delete(key);
    });
    turns.set(key, settled);
    return mine;
}

/** Everything a job in the container is handed. */
interface Box {
    readonly ports: RuntimePorts;
    readonly container: string;
    readonly target: core.ClientTarget;
}

/**
 * Run `work` in a container that can reach the database, and leave nothing
 * behind: the container, its files and the tunnel go whatever happened.
 */
function withBox<T>(
    ...args: Parameters<typeof inBox<T>>
): Promise<T> {
    return inTurn(`${args[3]}:${args[1]}`, () => inBox(...args));
}

async function inBox<T>(
    userId: string,
    connectionId: string,
    opened: Opened,
    job: "out" | "in",
    watch: SavedCopyWatch,
    work: (box: Box) => Promise<T>
): Promise<T> {
    const { address, tools } = opened;
    const local = (await getOrCreateLocalTarget(userId)) as TargetRow;
    const ports = await getPorts(local, userId).catch((error: unknown) => {
        console.error("database: no container runtime for a copy:", error);
        throw new DatabaseOperationError(
            "This Polaris cannot run containers, which copying a database needs."
        );
    });
    const container = `polaris-dbcopy-${job}-${shortHash(connectionId, 8)}`;
    let tunnel: { readonly host: string; readonly port: number; close(): void } | null = null;
    let up = false;
    try {
        await watch.step?.("Getting the database tools ready");
        await ports.composeDown(container).catch(() => undefined);
        up = true;
        await ports
            .composeUp(clientSpec(container, tools.image, local.proxyNetwork))
            .catch((error: unknown) => {
                console.error("database: the copy's container did not start:", error);
                throw new DatabaseOperationError(
                    `The tools for ${core.dbEngineLabel(tools.engine)} ${tools.version} could not be started. Check that this server has internet access and free disk space.`
                );
            });
        await runStep(ports, container, {
            argv: ["mkdir", "-p", "-m", "700", WORK_DIR],
            describe: "Preparing the copy"
        });

        let host = address.host;
        let port = address.port;
        if (address.tunnel) {
            await watch.step?.(`Opening the SSH tunnel to ${opened.name}`);
            const relay = sharedNetwork(
                Object.values(networkInterfaces()).flatMap((faces) => faces ?? []),
                containerNetworks(await ports.inspect(container).catch(() => null))
            );
            if (!relay)
                throw new DatabaseOperationError(
                    `The SSH tunnel to ${opened.name} could not be handed to the copy. Update Polaris and try again.`
                );
            tunnel = await openTunnel(address.tunnel, host, port, undefined, {
                bindHost: relay.bindHost,
                allowFrom: relay.containerIp
            }).catch((error: unknown) => {
                throw readable(error, `The SSH tunnel to ${opened.name} did not open.`);
            });
            host = tunnel.host;
            port = tunnel.port;
        }

        const target = await pointAt(ports, container, address, tools, host, port);
        return await work({ ports, container, target });
    } finally {
        tunnel?.close();
        if (up) await ports.composeDown(container).catch(() => undefined);
        await ports.dispose().catch(() => undefined);
    }
}

/** The database as the tools dial it, its certificates in files beside them. */
async function pointAt(
    ports: RuntimePorts,
    container: string,
    address: DataAddress,
    tools: core.ClientTools,
    host: string,
    port: number
): Promise<core.ClientTarget> {
    const { tls } = address;
    const verified = tls.mode === "verify-ca" || tls.mode === "verify-full";
    const files = { ca: null as string | null, cert: null as string | null, key: null as string | null };
    if (verified) {
        files.ca = `${WORK_DIR}/ca.pem`;
        // No authority of its own means a public one, and these images do not
        // all carry that list: the dashboard's is handed over.
        await putText(ports, container, files.ca, tls.ca ?? rootCertificates.join("\n"));
    }
    if (tls.mode !== "disable" && tls.clientCert && tls.clientKey) {
        files.cert = `${WORK_DIR}/client.pem`;
        files.key = `${WORK_DIR}/client.key`;
        // MongoDB's tools read both from the one file.
        const cert =
            tools.engine === "mongo" ? `${tls.clientCert.trim()}\n${tls.clientKey}` : tls.clientCert;
        await putText(ports, container, files.cert, cert);
        await putText(ports, container, files.key, tls.clientKey);
    }
    // The certificate is for a name, while what is dialed is the address that
    // name was judged to be, or the tunnel. The name is given that address here,
    // in this container only, so the check is the connection's own.
    let dialed = host;
    if (verified && tls.name && tls.name !== host && !/^[\d.]+$/.test(tls.name) && !tls.name.includes(":")) {
        await runStep(ports, container, {
            argv: ["sh", "-c", 'printf "%s %s\\n" "$1" "$2" >> /etc/hosts', "polaris", host, tls.name],
            describe: "Preparing the connection"
        });
        dialed = tls.name;
    }
    return {
        engine: tools.engine,
        host: dialed,
        port,
        database: address.engine === "redis" ? "" : (address.database ?? ""),
        username: address.username ?? "",
        password: address.password ?? "",
        authSource: address.authSource ?? "admin",
        tls: { mode: tls.mode, ...files }
    };
}

/** Report how large a file in the container has grown, until told to stop. */
function measure(box: Box, file: string, watch: SavedCopyWatch): () => Promise<void> {
    let running = true;
    const loop = (async () => {
        while (running) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            if (!running) return;
            const size = await box.ports
                .runIn(box.container, ["sh", "-c", 'wc -c < "$1" 2>/dev/null || echo 0', "polaris", file])
                .catch(() => null);
            const bytes = Number.parseInt(size?.output.trim() ?? "", 10);
            if (Number.isFinite(bytes) && bytes > 0)
                await Promise.resolve(watch.progress?.(bytes)).catch(() => undefined);
        }
    })();
    return () => {
        running = false;
        return loop;
    };
}

/**
 * The whole database as one file on this machine, ready to be put anywhere.
 * Read as the connection's owner; nothing in the database is changed.
 */
export async function dumpSaved(
    userId: string,
    connectionId: string,
    watch: SavedCopyWatch = {}
): Promise<staging.StagedArtifact> {
    const opened = await open(userId, connectionId);
    return withBox(userId, connectionId, opened, "out", watch, async (box) => {
        const at = new Date();
        const extension = core.clientExtension(opened.tools.engine);
        const inside = `${WORK_DIR}/copy.${extension}`;
        const command = core.clientDump(box.target, inside);
        await watch.step?.(`Copying the data out of ${opened.name}`);
        const stop = measure(box, inside, watch);
        try {
            await runStep(box.ports, box.container, command, [box.target.password]);
        } finally {
            await stop();
        }
        const dir = await staging.stageDir();
        try {
            const label = opened.name.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60) || "database";
            const fileName = `${label}-${staging.stamp(at)}.${extension}`;
            const staged = join(dir, fileName);
            const bytes = await box.ports.readFile(box.container, inside);
            await pipeline(
                Readable.fromWeb(bytes as import("node:stream/web").ReadableStream),
                createWriteStream(staged)
            );
            const artifact = await staging.stagedFrom(dir, staged, fileName, {
                engine: opened.tools.engine,
                version: opened.tools.version,
                database: box.target.database,
                takenAt: at.toISOString()
            });
            // A stream that ended early looks like a file that is simply shorter.
            const said = await box.ports.runIn(box.container, ["sh", "-c", 'wc -c < "$1"', "polaris", inside]);
            if (Number.parseInt(said.output.trim(), 10) !== artifact.sizeBytes)
                throw new DatabaseOperationError("The copy did not arrive whole. Try again.");
            return artifact;
        } catch (error) {
            await import("node:fs/promises").then(({ rm }) => rm(dir, { recursive: true, force: true }));
            throw error;
        }
    });
}

/** Engines whose copies load into each other. */
export function sameFamily(a: string, b: string): boolean {
    const family = (engine: string) => (engine === "mariadb" ? "mysql" : engine);
    return family(a) === family(b);
}

/** An older server may not read what a newer one wrote. */
export function assertNotOlder(engine: string, source: string, target: string, name: string): void {
    if (engine !== "postgres" && engine !== "mongo") return;
    const major = (version: string) => version.split(".")[0] ?? version;
    if (core.compareVersions(major(target), major(source)) < 0)
        throw new DatabaseOperationError(
            `${name} runs version ${target} and the data comes from version ${source}. Upgrade it first. Nothing was changed.`
        );
}

/** What stands in the way of writing to a saved connection, or null. */
export function writeRefusal(row: {
    readonly name: string;
    readonly engine: string;
    readonly readOnly: boolean;
}): string | null {
    if (row.engine === "redis")
        return `A copy of Redis can only be loaded into one Polaris runs. ${row.name} runs somewhere else, so nothing was changed.`;
    if (row.readOnly)
        return `${row.name} is read-only. Allow changes in the connection's settings first. Nothing was changed.`;
    return null;
}

/**
 * Replace what a saved connection's database holds with a copy on this machine.
 * The caller has already kept what is there now.
 */
export async function restoreSaved(
    userId: string,
    connectionId: string,
    copy: {
        readonly path: string;
        readonly engine: string;
        /** The server version it was taken from, when it is known. */
        readonly version?: string;
        readonly database?: string;
    },
    watch: SavedCopyWatch = {}
): Promise<void> {
    const opened = await open(userId, connectionId);
    const refusal = writeRefusal({
        name: opened.name,
        engine: opened.address.engine,
        readOnly: opened.address.readOnly
    });
    if (refusal) throw new DatabaseOperationError(refusal);
    if (!sameFamily(copy.engine, opened.tools.engine))
        throw new DatabaseOperationError(
            `That copy is of a different engine from ${opened.name}. Nothing was changed.`
        );
    if (copy.version) assertNotOlder(opened.tools.engine, copy.version, opened.tools.version, opened.name);
    await withBox(userId, connectionId, opened, "in", watch, async (box) => {
        const inside = `${WORK_DIR}/copy.${core.clientExtension(opened.tools.engine)}`;
        await watch.step?.("Copying the data into place");
        await stageInto(box.ports, box.container, copy.path, inside, (done, total) => {
            void Promise.resolve(watch.progress?.(done, total)).catch(() => undefined);
        });
        try {
            for (const step of core.clientRestore(box.target, inside, copy.database || undefined)) {
                await watch.step?.(step.describe);
                await runStep(box.ports, box.container, step, [box.target.password]);
            }
        } finally {
            await unstage(box.ports, box.container, inside);
        }
    });
}
