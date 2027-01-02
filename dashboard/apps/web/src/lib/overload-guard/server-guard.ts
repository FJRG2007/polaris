/**
 * The overload guard on a server Polaris deploys to.
 *
 * On the machine Polaris runs on it is part of the host daemon. Any other server
 * runs the same image with one job: no network, no writable files but its own
 * state, and the engine's socket to hold a container back with. It has to be
 * there, not here, because the moment it is needed is the moment that server
 * stops answering anything from outside. For the same reason it runs the services'
 * scheduled commands (`lib/deploy/server-timetable.ts`), a thread for each, and keeps
 * the number of their copies (`lib/deploy/server-copies.ts`), which it writes for that
 * server's edge.
 *
 * Everything runs as the login Polaris deploys with, which already has the
 * engine; nothing here needs root.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { execCommand } from "@polaris/ssh";
import { borrowSsh } from "@/lib/connection-pool";
import { DYNAMIC_DIR } from "@polaris/deploy";
import { onServer } from "@/lib/deploy/server-space";
import { getHostConnectionUnscoped } from "@/lib/host-service";
import { sshMachine, withImageUse } from "@/lib/deploy/image-store-lock";
import { guardStatusFromOutput, type GuardPolicy, type GuardStatus } from "./report";

/** The same name `guard.rs` treats as Polaris's own. */
export const GUARD_CONTAINER = "polaris-guard";
export const GUARD_IMAGE = "ghcr.io/fjrg2007/polaris-hostd:latest";
const GUARD_VOLUME = "polaris-guard";
/** Changed with what it is started with, so one started differently is replaced. */
const GUARD_SHAPE = "2";

/** Bring the guard up to the newest image, and start it if it is not running. */
export const ENSURE_GUARD = [
    `docker pull -q ${GUARD_IMAGE} >/dev/null 2>&1 || true`,
    `want=$(docker image inspect -f '{{.Id}}' ${GUARD_IMAGE} 2>/dev/null) || { echo POLARIS_GUARD=no-image; exit 0; }`,
    `have=$(docker inspect -f '{{.Image}} {{.State.Running}} {{index .Config.Labels "polaris.shape"}}' ${GUARD_CONTAINER} 2>/dev/null)`,
    `if [ "$have" = "$want true ${GUARD_SHAPE}" ]; then echo POLARIS_GUARD=running; exit 0; fi`,
    `mkdir -p ${DYNAMIC_DIR} 2>/dev/null || true`,
    `docker rm -f ${GUARD_CONTAINER} >/dev/null 2>&1`,
    [
        `docker run -d --name ${GUARD_CONTAINER} --label polaris.shape=${GUARD_SHAPE} --restart unless-stopped`,
        "--network none --read-only --cap-drop ALL --security-opt no-new-privileges",
        // The edge's directory belongs to the login Polaris deploys with.
        "--cap-add DAC_OVERRIDE",
        // The last thing the kernel ends when memory runs out, and never what
        // makes it run out.
        "--oom-score-adj -900 --memory 128m --pids-limit 1024 --log-opt max-size=1m",
        "-v /var/run/docker.sock:/var/run/docker.sock",
        `-v ${GUARD_VOLUME}:/var/cache/polaris-hostd`,
        `-v ${DYNAMIC_DIR}:/dynamic`,
        `${GUARD_IMAGE} guard >/dev/null 2>&1`,
        "&& echo POLARIS_GUARD=started || echo POLARIS_GUARD=failed"
    ].join(" ")
].join("\n");

/** What a server that runs no guard prints, told apart from one that is silent. */
const NONE = "POLARIS_GUARD=none";
export const READ_GUARD = `docker exec ${GUARD_CONTAINER} polaris-hostd guard-status 2>/dev/null || echo ${NONE}`;

export type ServerGuard =
    | { readonly state: "unreachable" }
    | { readonly state: "missing" }
    | { readonly state: "running"; readonly status: GuardStatus };

export async function readServerGuard(hostId: string): Promise<ServerGuard> {
    const said = await onServer(hostId, READ_GUARD);
    if (said === null) return { state: "unreachable" };
    const status = guardStatusFromOutput(said);
    return status ? { state: "running", status } : { state: "missing" };
}

/** Install or update it. False when the server could not be asked or refused. */
export async function ensureServerGuard(hostId: string): Promise<boolean> {
    const host = await prisma.host.findUnique({
        where: { id: hostId },
        select: { address: true, port: true }
    });
    if (!host) return false;
    // A prune on that server would take the image between the pull and the start.
    const said = await withImageUse(sshMachine(host.address, host.port), () =>
        onServer(hostId, ENSURE_GUARD)
    );
    return said !== null && /POLARIS_GUARD=(running|started)/.test(said);
}

/** Run one of the guard's own commands on a server, with its input on stdin so nothing
 *  in it ever reaches a shell. Null when the server could not be reached. */
export async function askServerGuard(
    hostId: string,
    command: "guard-policy" | `${"timetable" | "copies"}${"" | "-read" | "-done"}`,
    input?: string
): Promise<{ readonly code: number; readonly output: string } | null> {
    const connection = await getHostConnectionUnscoped(hostId).catch(() => null);
    if (!connection) return null;
    const lease = await borrowSsh("exec", connection.id, {
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        pinnedHostKey: connection.hostKey
    }).catch(() => null);
    if (!lease) return null;
    try {
        // Joined once whole: a character may arrive in two pieces.
        const said: Buffer[] = [];
        const { code } = await execCommand(
            lease.client,
            `docker exec ${input === undefined ? "" : "-i "}${GUARD_CONTAINER} polaris-hostd ${command}`,
            { onStdout: (chunk) => void said.push(chunk), ...(input === undefined ? {} : { input }) }
        );
        return { code: code ?? -1, output: Buffer.concat(said).toString("utf8") };
    } catch {
        return null;
    } finally {
        lease.release();
    }
}

/** Hand the guard its policy. */
export async function setServerGuardPolicy(hostId: string, policy: GuardPolicy): Promise<boolean> {
    const answer = await askServerGuard(hostId, "guard-policy", JSON.stringify(policy));
    return answer?.code === 0;
}
