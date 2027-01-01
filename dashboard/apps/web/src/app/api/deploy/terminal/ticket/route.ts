import { wakeMachine } from "@/lib/agents/machine/pause";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit-service";
import { apiPermission, apiUser } from "@/lib/api-session";
import { accessFor } from "@/lib/container-service";
import { currentReleaseRef } from "@/lib/deploy/releases";
import { resolveDockerTransport } from "@/lib/docker-service";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { userHasManage } from "@/lib/session";
import { RUNNER_REF, canOpenHostShell, mintTerminalTicket } from "@/lib/terminal-service";
import { readerWords } from "@/lib/i18n/reader-words";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mint a one-shot terminal ticket for a container on a deploy target, a shell on
 * a registered server, or a container on a Containers connection.
 *
 * Each case is authorized here rather than at redeem time: a ticket that cannot
 * be used should never be handed out, and the ownership check is what stops one
 * operator opening a shell on another's machine. A Containers ticket is gated on
 * system.manage, the same permission that already governs every other action on
 * an engine there, and its connection is resolved once up front so an
 * unreachable one fails before a terminal is opened rather than after.
 */
export async function POST(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as {
        applicationId?: string;
        sessionId?: string;
        hostId?: string;
        connectionId?: string;
        containerRef?: string;
        mode?: string;
        /** For a server shell: the long-lived session to return to. */
        terminalSessionId?: string;
    } | null;

    if (body?.connectionId) return mintContainersTicket(body.connectionId, body.containerRef ?? "");

    // A session terminal is the Agents app's, not Deploy's, so it is authorized
    // before the deploy permission below is asked for at all.
    if (body?.sessionId) {
        const session = sessionTicketBody.safeParse(body);
        if (!session.success)
            return NextResponse.json({ error: (await readerWords("api"))("errors.sessionNotFound") }, { status: 400 });
        return mintSessionTicket(
            session.data.sessionId,
            session.data.shell === true,
            session.data.shellNumber
        );
    }

    const user = await apiPermission("deploy.manage");

    if (user instanceof Response) return user;

    if (body?.applicationId) {
        return mintServiceTicket(
            user.id,
            body.applicationId,
            body.mode === "logs" ? "logs" : "terminal"
        );
    }

    if (body?.hostId) {
        const asRoot = body.mode === "ssh-root";
        if (!(await canOpenHostShell(user.id, body.hostId, asRoot))) {
            // One answer for "no such server" and "that server never granted root",
            // since the caller has no business telling the two apart.
            return NextResponse.json(
                { error: (await readerWords("api"))("errors.serverNotFound") },
                { status: 404 }
            );
        }
        // The sidecar only finds the session if this same user opened it on this
        // same server in this mode, so the id is a pointer, never an authority.
        const resume =
            typeof body.terminalSessionId === "string" && UUID.test(body.terminalSessionId)
                ? body.terminalSessionId
                : "";
        const token = await mintTerminalTicket(user.id, {
            targetId: body.hostId,
            containerRef: resume,
            mode: asRoot ? "ssh-root" : "ssh"
        });
        // Going back to a shell that is already open is not opening another.
        if (!resume) await opened(user.id, "host", body.hostId, { account: asRoot ? "root" : "login" });
        return NextResponse.json({ token });
    }

    return NextResponse.json(
        { error: (await readerWords("api"))("errors.terminalTargetRequired") },
        { status: 400 }
    );
}

/**
 * A terminal on a live coding-agent session.
 *
 * Attaching to somebody's agent is watching them work and being able to type at
 * it, so it wants the permission that manages agents rather than the one that
 * reads them. The container is resolved here from the session row: the caller
 * names a session and never a container, which is what stops a ticket being
 * asked for one they have no standing on.
 *
 * Only a `local` session has one. A session on an enrolled server lives in a tmux
 * on that machine, and the way to that terminal is the server's own shell -
 * offering a second door to it here would be a second thing to get wrong.
 */
/** Write down that somebody opened a shell, and on what: it reaches everything the
 *  machine or the container does, so who had one has to be answerable later. */
function opened(
    actorId: string,
    targetType: "application" | "host" | "docker" | "agentSession",
    targetId: string,
    metadata?: Record<string, string>
): Promise<void> {
    return recordAudit({ actorId, action: "terminal.open", targetType, targetId, metadata });
}

/** A session terminal: the agent's own, or with `shell` one more shell beside it. */
const sessionTicketBody = z
    .object({
        sessionId: z.string().uuid(),
        shell: z.boolean().optional(),
        shellNumber: z.number().int().min(0).max(999).optional()
    })
    .passthrough();

async function mintSessionTicket(
    sessionId: string,
    shell = false,
    shellNumber?: number
): Promise<Response> {
    const user = await apiPermission("agents.manage");
    if (user instanceof Response) return user;
    const session = await prisma.agentSession.findFirst({
        // The same two ways of reaching a session the list uses: through the
        // repository's owner, or - for a workspace, which has no repository to
        // resolve through - through whoever started it.
        where: {
            id: sessionId,
            OR: [{ repo: { ownerId: user.id } }, { repoId: null, startedById: user.id }]
        },
        select: { containerId: true, place: true, state: true, runnerId: true, startedById: true }
    });
    if (!session)
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.sessionNotFound") },
            { status: 404 }
        );
    // A session on somebody's own computer is reached through its runner, and
    // only by the person whose computer it is.
    const onComputer = session.place === "computer" && session.runnerId && session.startedById === user.id;
    // A shell beside the agent is a container's; a runner offers only the agent's own.
    if ((shell && onComputer) || (!onComputer && (session.place !== "local" || !session.containerId))) {
        return NextResponse.json(
            {
                error: (await readerWords("api"))("errors.sessionOnServer")
            },
            { status: 409 }
        );
    }
    if (session.state === "stopped" || session.state === "failed") {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.sessionEnded") },
            { status: 409 }
        );
    }
    // A paused machine is resumed for the terminal about to open on it.
    if (!onComputer) await wakeMachine(sessionId);
    const token = await mintTerminalTicket(user.id, {
        targetId: sessionId,
        containerRef: onComputer
            ? `${RUNNER_REF}${session.runnerId}`
            : `${session.containerId ?? ""}${shell && shellNumber !== undefined ? `#${shellNumber}` : ""}`,
        mode: shell ? "agent-shell" : "agent"
    });
    if (shell) await opened(user.id, "agentSession", sessionId);
    return NextResponse.json({ token });
}

/**
 * A console on one deployed service.
 *
 * The caller names the service and nothing else. Which container that is - a
 * service keeping its releases side by side runs each under its own name - is
 * resolved here from the service's current release, so a ticket can never be
 * asked for a container the caller has no standing on: the target and the
 * container both come from the row the access check just passed.
 *
 * `console.use` rather than the ability to deploy, because a shell inside the
 * container reaches whatever the container can, its variables included - which
 * is a decision worth making on its own.
 */
async function mintServiceTicket(
    userId: string,
    applicationId: string,
    mode: "terminal" | "logs"
): Promise<Response> {
    try {
        await requireApplicationAccess(
            applicationId,
            userId,
            mode === "logs" ? "logs.read" : "console.use"
        );
    } catch {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.serviceMissing") },
            { status: 404 }
        );
    }
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: {
            id: true,
            slug: true,
            targetId: true,
            currentDeploymentId: true,
            environment: { select: { project: { select: { slug: true } } } }
        }
    });
    if (!app)
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.serviceMissing") },
            { status: 404 }
        );
    const serving = await currentReleaseRef(app);
    const token = await mintTerminalTicket(userId, {
        targetId: app.targetId,
        containerRef: serving.name,
        mode
    });
    if (mode === "terminal") await opened(userId, "application", app.id);
    return NextResponse.json({ token });
}

/**
 * A console on a container listed in the Containers app. The local engine is
 * brokered by the host daemon and keeps the existing `terminal` mode; every
 * other connection is reached over its own Docker transport, which the sidecar
 * cannot build for itself, so it is resolved here to fail fast on a connection
 * that is gone, unpinned, or missing its key.
 */
async function mintContainersTicket(connectionId: string, containerRef: string): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (!(await userHasManage(user, "system.manage"))) {
        return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    if (!containerRef || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(containerRef)) {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.containerRequired") },
            { status: 400 }
        );
    }
    if (accessFor(connectionId) !== "hostd") {
        try {
            await resolveDockerTransport(connectionId, user.id);
        } catch (caught) {
            return NextResponse.json(
                {
                    error:
                        caught instanceof Error
                            ? caught.message
                            : (await readerWords("api"))("errors.connectionNotFound")
                },
                { status: 404 }
            );
        }
    }
    const token = await mintTerminalTicket(user.id, {
        targetId: connectionId,
        containerRef,
        mode: accessFor(connectionId) === "hostd" ? "terminal" : "docker"
    });
    await opened(user.id, "docker", connectionId, { container: containerRef });
    return NextResponse.json({ token });
}
