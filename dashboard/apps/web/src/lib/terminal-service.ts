/**
 * One-shot terminal tickets. A terminal is a WebSocket to the deploy sidecar; the
 * browser cannot set an Authorization header on a WS, so the client mints a
 * short-lived, single-use ticket here and presents its token over the
 * Sec-WebSocket-Protocol header. The sidecar redeems it (burning it) and derives
 * the authorized target and container server-side - the client never names the
 * exec command.
 *
 * Three kinds of terminal share the mechanism. `terminal` and `logs` open a
 * channel on a container through the host daemon; `ssh` opens a shell on a
 * registered server, and there `targetId` holds the Host id; `docker` opens a
 * shell in a container on a Containers connection that is reached over its own
 * Docker transport rather than through the daemon. Redeeming an `ssh` or
 * `docker` ticket also decrypts that connection's credentials, because the
 * sidecar runs outside the Next bundle and cannot reach the master key or Prisma
 * itself.
 */

import { prisma } from "@polaris/db";
import { getHostConnection, getHostConnectionUnscoped } from "@/lib/host-service";
import { terminalSessionCap } from "@/lib/terminal-session-cap";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { resolveDockerTransport, type DockerTransportTarget } from "@/lib/docker-service";

const TICKET_TTL_MS = 60_000;

/** The `containerRef` of an `agent` ticket for a session on somebody's own
 *  computer: the runner it is on, after this prefix. Written only by the
 *  ticket route, from the session row. */
export const RUNNER_REF = "runner:";

/** What a ticket authorizes. `ssh` is a shell on a registered server as the Polaris
 *  login; `ssh-root` is one as root, which only a server whose enrollment granted
 *  sudo can offer. `agent` attaches to the terminal a coding-agent session is
 *  running in, which is the same container mechanism pointed at a different
 *  command. Kept as separate modes rather than a flag on the ticket because the
 *  mode is what the sidecar turns into a command, and the client never gets to
 *  name that command. */
export type TerminalMode =
    | "terminal"
    | "logs"
    | "ssh"
    | "ssh-root"
    | "docker"
    | "agent"
    | "agent-shell"
    | "console"
    | "host-command";

export interface MintTicketInput {
    targetId: string;
    containerRef: string;
    mode: TerminalMode;
}

/** Mint a ticket and return the raw token (shown to the client once). */
export async function mintTerminalTicket(userId: string, input: MintTicketInput): Promise<string> {
    const token = generateToken();
    await prisma.deployTicket.create({
        data: {
            tokenHash: hashToken(token),
            userId,
            targetId: input.targetId,
            containerRef: input.containerRef,
            mode: input.mode,
            expiresAt: new Date(Date.now() + TICKET_TTL_MS)
        }
    });
    return token;
}

/** SSH connection parameters handed to the sidecar for an `ssh` ticket. The
 *  private key is included because only this process can decrypt it. */
export interface SshTarget {
    host: string;
    port: number;
    username: string;
    privateKey?: string;
    password?: string;
    passphrase?: string;
    hostKey?: string;
}

export interface RedeemedTicket {
    /** Who minted it. The sidecar scopes a long-lived server shell to this user,
     *  so one user can never attach to another's. */
    userId: string;
    targetId: string;
    /** For `ssh`/`ssh-root`: the session to return to, or empty for a new one. */
    containerRef: string;
    mode: TerminalMode;
    /** Present only for `ssh`, and only when the host still resolves. */
    ssh?: SshTarget;
    /** For `host-command`: the words run in the terminal, as root. */
    argv?: string[];
    /** For `agent-shell`: which of the session's shells. */
    shell?: number;
    /** For `ssh`/`ssh-root`: how many long-lived shells this user may hold. */
    sessionCap?: number;
    /** Present only for `docker`, and only when the connection still resolves. */
    docker?: DockerTransportTarget;
    /** For an `agent` ticket on a computer session: the runner and session the
     *  sidecar attaches through (`runner-sidecar.mjs`). */
    runner?: { runnerId: string; sessionId: string };
}

/**
 * Redeem and burn a one-shot ticket, returning its server-derived target. The
 * terminal sidecar calls this over an internal HTTP route rather than touching
 * Prisma directly, because it runs as a separate process outside the Next
 * standalone bundle where the workspace packages are not resolvable.
 *
 * The host is resolved scoped to the user who minted the ticket, so a ticket
 * cannot outlive their access to the server it names.
 */
export async function redeemTerminalTicket(token: string): Promise<RedeemedTicket | null> {
    const ticket = await prisma.deployTicket.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!ticket || ticket.usedAt || ticket.expiresAt < new Date()) return null;
    // A Polaris Terminal viewer's ticket (lib/terminal/relay.ts) opens nothing here.
    if (ticket.mode === "relay") return null;
    await prisma.deployTicket.update({ where: { id: ticket.id }, data: { usedAt: new Date() } });

    const mode = resolveMode(ticket.mode);
    if (mode === "docker") {
        try {
            return {
                userId: ticket.userId,
                targetId: ticket.targetId,
                containerRef: ticket.containerRef,
                mode,
                docker: await resolveDockerTransport(ticket.targetId, ticket.userId)
            };
        } catch {
            // The connection was removed, or was never this user's. The ticket is
            // already burned, which is the right outcome either way.
            return null;
        }
    }
    if (mode === "agent" && ticket.containerRef.startsWith(RUNNER_REF)) {
        const runnerId = ticket.containerRef.slice(RUNNER_REF.length);
        // Still on that runner, and that runner still the minter's.
        const [row, runner] = await Promise.all([
            prisma.agentSession.findFirst({
                where: { id: ticket.targetId, place: "computer", runnerId, startedById: ticket.userId },
                select: { id: true }
            }),
            prisma.agentRunner.findFirst({ where: { id: runnerId, userId: ticket.userId }, select: { id: true } })
        ]);
        if (!row || !runner) return null;
        return {
            userId: ticket.userId,
            targetId: ticket.targetId,
            containerRef: ticket.containerRef,
            mode,
            runner: { runnerId, sessionId: row.id }
        };
    }
    if (mode === "agent-shell") {
        // `<container>#<number>`: which of the session's kept shells to take up.
        const [containerRef = "", number] = ticket.containerRef.split("#");
        return {
            userId: ticket.userId,
            targetId: ticket.targetId,
            containerRef,
            mode,
            ...(number === undefined ? {} : { shell: Number(number) }),
            docker: await agentContainerTransport(ticket.targetId)
        };
    }
    if (mode === "agent") {
        return {
            userId: ticket.userId,
            targetId: ticket.targetId,
            containerRef: ticket.containerRef,
            mode,
            docker: await agentContainerTransport(ticket.targetId)
        };
    }
    let argv: string[] | undefined;
    if (mode === "host-command") {
        argv = parseHostCommand(ticket.containerRef) ?? undefined;
        if (!argv) return null;
    }
    if (mode !== "ssh" && mode !== "ssh-root" && mode !== "host-command") {
        return {
            userId: ticket.userId,
            targetId: ticket.targetId,
            containerRef: ticket.containerRef,
            mode
        };
    }

    try {
        const connection = await getHostConnection(ticket.targetId, ticket.userId);
        return {
            userId: ticket.userId,
            targetId: ticket.targetId,
            containerRef: ticket.containerRef,
            mode,
            ...(argv ? { argv } : {}),
            sessionCap: await terminalSessionCap(),
            ssh: {
                host: connection.address,
                port: connection.port,
                username: connection.username,
                privateKey:
                    connection.auth.method === "key" ? connection.auth.privateKey : undefined,
                password:
                    connection.auth.method === "password" ? connection.auth.password : undefined,
                passphrase:
                    connection.auth.method === "key" ? connection.auth.passphrase : undefined,
                hostKey: connection.hostKey
            }
        };
    } catch {
        // The host was removed, or was never this user's. The ticket is already
        // burned, which is the right outcome either way.
        return null;
    }
}

/**
 * How to reach an agent session's container when it was placed on a pool
 * server rather than this box (`session-placement`): that server's engine over
 * SSH. Undefined for one on this box, which the daemon reaches. Unscoped for
 * the reason the session runtime gives - minting the ticket already checked
 * the reader may open this session, and where it runs is the pool's.
 */
async function agentContainerTransport(
    sessionId: string
): Promise<DockerTransportTarget | undefined> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { place: true, hostId: true }
    });
    if (!row || row.place !== "local" || !row.hostId) return undefined;
    const host = await getHostConnectionUnscoped(row.hostId).catch(() => null);
    if (!host) return undefined;
    return {
        transport: "ssh",
        host: host.address,
        port: host.port,
        username: host.username,
        auth: host.auth,
        pinnedHostKey: host.hostKey ? [host.hostKey] : []
    };
}

function resolveMode(value: string): TerminalMode {
    if (value === "logs") return "logs";
    if (value === "ssh") return "ssh";
    if (value === "ssh-root") return "ssh-root";
    if (value === "docker") return "docker";
    if (value === "agent") return "agent";
    if (value === "agent-shell") return "agent-shell";
    if (value === "console") return "console";
    if (value === "host-command") return "host-command";
    return "terminal";
}

/**
 * A ticket for a game server's live console: its container's output, the
 * recent part first and then as it is printed. Output only - the sidecar opens
 * no exec for it, and a command still goes through the console's own action,
 * where it is checked and audited. The caller has checked `games.console`.
 *
 * Null when the server runs somewhere the sidecar cannot follow (a registered
 * server rather than this box); the console then reads its log as before.
 */
export async function mintConsoleTicket(
    userId: string,
    ownerId: string,
    applicationId: string
): Promise<string | null> {
    const { localRuntimeContainer } = await import("@/lib/deploy-service");
    const container = await localRuntimeContainer(applicationId, ownerId);
    if (!container) return null;
    return mintTerminalTicket(userId, { targetId: applicationId, containerRef: container, mode: "console" });
}

/** The most words, and the longest word, a `host-command` ticket carries. */
const HOST_COMMAND_WORDS = 16;
const HOST_COMMAND_WORD = 256;
/** The program: a bare name, never a path or anything a shell reads as syntax. */
const HOST_COMMAND_PROGRAM = /^[a-z][a-z0-9._-]{0,63}$/;

/** The words of a `host-command` ticket, or null when they are not a plain argument list. */
export function parseHostCommand(stored: string): string[] | null {
    let words: unknown;
    try {
        words = JSON.parse(stored);
    } catch {
        return null;
    }
    if (!Array.isArray(words) || words.length === 0 || words.length > HOST_COMMAND_WORDS) return null;
    for (const word of words) {
        if (typeof word !== "string" || word.length === 0 || word.length > HOST_COMMAND_WORD) return null;
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u001f\u007f]/.test(word)) return null;
    }
    return HOST_COMMAND_PROGRAM.test(words[0]) ? (words as string[]) : null;
}

/**
 * A ticket for a terminal that runs one program as root on a registered server
 * (an app's console for something running there - a virtual machine's serial
 * console, say) instead of a login shell. The words are the calling app's
 * server code's, never the browser's: they travel in the ticket and the sidecar
 * quotes each one. Null when the user may not open a root shell there, or the
 * words are not a plain argument list.
 */
export async function mintHostCommandTicket(
    userId: string,
    hostId: string,
    argv: readonly string[]
): Promise<string | null> {
    const stored = JSON.stringify(argv);
    if (!parseHostCommand(stored)) return null;
    if (!(await canOpenHostShell(userId, hostId, true))) return null;
    return mintTerminalTicket(userId, { targetId: hostId, containerRef: stored, mode: "host-command" });
}

/**
 * Whether a user may open a shell on this server, and as root if they asked for
 * one. Owner-scoped and checked before a ticket exists, so an unauthorized request
 * never mints one.
 *
 * A root shell is refused on a server whose enrollment did not grant sudo. The
 * refusal is here rather than at the far end because the alternative is a terminal
 * that opens and then answers every command with a sudo error, which reads as
 * Polaris being broken rather than as a capability that was never granted.
 */
export async function canOpenHostShell(
    userId: string,
    hostId: string,
    asRoot = false
): Promise<boolean> {
    const row = await prisma.host.findFirst({
        where: { id: hostId, ownerId: userId },
        select: { id: true, sudo: true }
    });
    if (!row) return false;
    return asRoot ? row.sudo : true;
}
