/**
 * The work of a session that never reached GitHub - commits no remote has,
 * staged and unstaged changes, new files - taken along by a fork or a copy.
 *
 * Packed on the parent's machine while it is still there, kept on this server
 * until the new session has its checkout, and put into it before its first
 * turn. It travels through the daemon's file routes (or the server's own SSH),
 * never through a command's output, which is capped.
 *
 * Server-only. The caller passes how a command is run in a session
 * (`runInSession`), which keeps this file below the runtime.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { Readable } from "node:stream";
import { loadEnv } from "@polaris/config";
import { randomBytes } from "node:crypto";
import { execCommand } from "@polaris/ssh";
import { shellQuote } from "./session-hooks";
import { borrowSsh } from "@/lib/connection-pool";
import * as scripts from "./session-carry-scripts";
import { getHostConnectionUnscoped } from "@/lib/host-service";
import { containerPorts, withContainerPorts } from "./session-ports";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";

type Run = (
    sessionId: string,
    command: string,
    options?: { evenIfFinished?: boolean }
) => Promise<{ code: number; output: string }>;

/** What there is to take along, or why it cannot be. `null` is nothing. */
export type CarriedWork = { pack: Buffer } | { problem: "toolarge" | "unreachable" | "computer" };

/** Said on the new session, in English like the rest of its system lines. */
export const CARRY_PROBLEMS = {
    toolarge: `The work the earlier session had not pushed is larger than ${scripts.CARRY_LIMIT_BYTES / (1024 * 1024)} MB and did not come along. It is still on that session's machine.`,
    unreachable:
        "Polaris could not read the work the earlier session had not pushed, so only what was pushed is here.",
    computer:
        "The earlier session ran on a computer, so work it had not pushed is still there. Only what was pushed is here.",
    toComputer:
        "Work the earlier session had not pushed cannot be put on a computer. Only what was pushed is here.",
    failed: "The work the earlier session had not pushed did not apply here, so this session goes on with what was pushed."
} as const;

/** One left this long was never going to be applied. */
const STALE_MS = 7 * 24 * 60 * 60_000;

const folder = () => join(loadEnv().POLARIS_DATA_DIR, "agent-carried");
const fileOf = (sessionId: string) => join(folder(), `${sessionId}.tar`);

async function placeOf(sessionId: string) {
    return prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { place: true, hostId: true, containerId: true, workdir: true }
    });
}

type Place = NonNullable<Awaited<ReturnType<typeof placeOf>>>;

async function overSsh<T>(
    hostId: string,
    work: (client: Parameters<typeof execCommand>[0]) => Promise<T>
): Promise<T> {
    const host = await getHostConnectionUnscoped(hostId);
    const lease = await borrowSsh("exec", host.id, {
        host: host.address,
        port: host.port,
        username: host.username,
        auth: host.auth,
        pinnedHostKey: host.hostKey
    });
    try {
        return await work(lease.client);
    } finally {
        lease.release();
    }
}

/** A file on the session's machine, whole, or null past the limit. */
async function readMachineFile(place: Place, path: string): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    const keep = (chunk: Buffer): void => {
        size += chunk.length;
        if (size <= scripts.CARRY_LIMIT_BYTES) chunks.push(chunk);
    };
    if (place.place === "host") {
        const result = await overSsh(place.hostId!, (client) =>
            execCommand(client, `cat -- ${shellQuote(path)}`, { onStdout: keep })
        );
        if (result.code !== 0) throw new Error("the pack could not be read");
    } else {
        const ports = await containerPorts(place.hostId);
        try {
            const reader = (await ports.readFile(place.containerId!, path)).getReader();
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                keep(Buffer.from(value));
                if (size > scripts.CARRY_LIMIT_BYTES) {
                    await reader.cancel().catch(() => undefined);
                    break;
                }
            }
        } finally {
            await Promise.resolve(ports.dispose?.()).catch(() => undefined);
        }
    }
    return size > scripts.CARRY_LIMIT_BYTES ? null : Buffer.concat(chunks);
}

async function writeMachineFile(place: Place, path: string, bytes: Buffer): Promise<void> {
    if (place.place === "host") {
        const result = await overSsh(place.hostId!, (client) =>
            execCommand(client, `umask 077; cat > ${shellQuote(path)}`, { input: bytes })
        );
        if (result.code !== 0) throw new Error("the pack could not be written");
        return;
    }
    await withContainerPorts(place.hostId, async (ports) => {
        if (!ports.writeFile) throw new Error("this engine cannot write a file");
        await ports.writeFile(place.containerId!, path, Readable.from([bytes]), bytes.length);
    });
}

/** Pack what a session has not pushed, its machine running or kept. */
export async function packWork(sessionId: string, run: Run): Promise<CarriedWork | null> {
    try {
        const place = await placeOf(sessionId);
        if (!place) return null;
        if (place.place === "computer") return { problem: "computer" };
        // Gone with its machine: what it had was saved to its branch then.
        if (place.place === "host" ? !place.hostId : !place.containerId) return null;
        const out = `/tmp/polaris-carry-${randomBytes(12).toString("hex")}.tar`;
        const ran = await run(sessionId, scripts.packScript(place.workdir, out), {
            evenIfFinished: true
        });
        const said = scripts.carrySaid(ran.output);
        if (said?.word === "none" || said?.word === "nocheckout") return null;
        if (said?.word === "toolarge") return { problem: "toolarge" };
        if (said?.word !== "packed") return { problem: "unreachable" };
        try {
            const pack = await readMachineFile(place, out);
            return pack ? { pack } : { problem: "toolarge" };
        } finally {
            await run(sessionId, `rm -f ${shellQuote(out)}`, { evenIfFinished: true }).catch(
                () => undefined
            );
        }
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: its unpushed work was not packed:`, error);
        return { problem: "unreachable" };
    }
}

/** Keep a pack for the session that is to receive it. */
export async function stageWork(sessionId: string, pack: Buffer): Promise<void> {
    const dir = folder();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(dir)) {
        const path = join(dir, name);
        const old = await stat(path).then(
            (entry) => Date.now() - entry.mtimeMs > STALE_MS,
            () => false
        );
        if (old) await rm(path, { force: true });
    }
    await writeFile(fileOf(sessionId), pack, { mode: 0o600 });
}

const applying = new Map<string, Promise<boolean>>();

/** Whether a pack is waiting for this session's checkout, or going in now. */
export async function isWorkWaiting(sessionId: string): Promise<boolean> {
    if (applying.has(sessionId)) return true;
    return Promise.resolve()
        .then(() => stat(fileOf(sessionId)))
        .then(
            () => true,
            () => false
        );
}

/**
 * Put a waiting pack into the session's checkout, once. Call it when the
 * checkout is ready; every caller of one session waits for the same run.
 * False means it did not go in, which the caller says on the session.
 */
export function applyStagedWork(sessionId: string, run: Run): Promise<boolean> {
    const running = applying.get(sessionId);
    // The first caller says what happened; the others only wait.
    if (running) return running.then(() => true);
    const work = apply(sessionId, run)
        .catch((error: unknown) => {
            console.error(`[agent-session] ${sessionId}: the carried work did not apply:`, error);
            return false;
        })
        .finally(() => applying.delete(sessionId));
    applying.set(sessionId, work);
    return work;
}

async function apply(sessionId: string, run: Run): Promise<boolean> {
    const claimed = `${fileOf(sessionId)}.applying`;
    // The rename is the claim: whoever loses it has nothing to do.
    const mine = await rename(fileOf(sessionId), claimed).then(
        () => true,
        () => false
    );
    if (!mine) return true;
    try {
        const place = await placeOf(sessionId);
        if (!place) return false;
        const pack = await readFile(claimed);
        const remote = `/tmp/polaris-carry-${sessionId}.tar`;
        await writeMachineFile(place, remote, pack);
        const ran = await run(sessionId, scripts.applyScript(place.workdir, remote));
        return scripts.carrySaid(ran.output)?.word === "applied";
    } finally {
        await rm(claimed, { force: true });
    }
}
