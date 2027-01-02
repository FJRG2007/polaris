/**
 * Working on a session's checkout by hand: saving a file, moving files about,
 * and git from staging to a push. Routes, so a tab opened before an update can
 * still save what was typed in it.
 *
 * Each step finds the session again as the person asking; every path is
 * checked where it is used (`session-checkout.ts`).
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { actionRoute } from "@/lib/poll-route";
import { stopPortScript } from "@/lib/agents/port-stop";
import { runInSession } from "@/lib/agents/session-runtime";
import { writeCommitMessage, writePullText } from "@/lib/polar/commit-message";
import { requirePermission } from "@/lib/session";
import { notebookStepSchema } from "@/lib/polar/workbench/notebook-run";
import { notebookState, stepNotebook } from "@/lib/agents/session-notebook";
import * as checkout from "@/lib/agents/session-checkout";
import * as extras from "@/lib/agents/session-extra";
import { readCommittedFile } from "@/lib/agents/session-files";
import { getSession, type SessionView } from "@/lib/agents/session-service";
import {
    GIT_STEPS,
    MAX_PATHS,
    SYNC_STEPS,
    BRING_STEPS,
    HALFWAY_STEPS,
    MAX_WRITE_BYTES
} from "@/lib/agents/checkout-scripts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const path = z.string().min(1).max(1024);
const paths = z.array(path).min(1).max(MAX_PATHS);
/** Every character of a file can take six in JSON, and a list of paths is long. */
const FILE_BODY = MAX_WRITE_BYTES * 6 + 4096;
const PATHS_BODY = MAX_PATHS * 1100;

function step<S extends z.ZodRawShape>(
    shape: S,
    run: (
        session: SessionView,
        input: z.infer<z.ZodObject<S>>,
        userId: string
    ) => Promise<unknown>,
    options: { maxBody?: number; read?: boolean } = {}
) {
    return actionRoute(
        z.object({
            sessionId: z.string().uuid(),
            /** The folder of another repository of the session, for a git step. */
            repo: z.string().max(200).optional(),
            input: z.object(shape)
        }),
        async ({ sessionId, repo, input }) => {
            const user = await requirePermission("agents.manage");
            if (user.viewingAs && !options.read) return { ok: false, problem: "viewing" };
            const session = await getSession(sessionId, user.id);
            const target = session && repo ? extras.extraView(session, repo) : session;
            // Another repository is reached with the starter's sign-in, so only
            // they change anything there.
            if (!target || (repo && !options.read && session!.ownerId !== user.id))
                return { ok: false, problem: "missing" };
            return run(target, input as z.infer<z.ZodObject<S>>, user.id);
        },
        { maxBody: options.maxBody }
    );
}

const STEPS: Record<string, (request: Request) => Promise<Response>> = {
    write: step(
        {
            path,
            // Characters, which are never more than the bytes counted later.
            text: z.string().max(MAX_WRITE_BYTES),
            version: z.string().min(1).max(100),
            force: z.boolean(),
            /** Formatted on the way in, as the repository itself formats. */
            format: z.boolean().optional()
        },
        checkout.writeSessionFile,
        { maxBody: FILE_BODY }
    ),
    folder: step({ path }, (session, input) => checkout.makeSessionFolder(session, input.path)),
    move: step({ from: path, to: path, copy: z.boolean() }, checkout.moveSessionPath),
    delete: step({ paths }, (session, input) => checkout.deleteSessionPaths(session, input.paths), {
        maxBody: PATHS_BODY
    }),
    committed: step({ path }, (session, input) => readCommittedFile(session.id, input.path), {
        read: true
    }),
    search: step(
        {
            text: z
                .string()
                .min(1)
                .max(500)
                .refine((text) => !/[\n\0]/.test(text)),
            where: z.string().max(500),
            matchCase: z.boolean(),
            word: z.boolean(),
            regexp: z.boolean()
        },
        checkout.searchSession,
        { read: true }
    ),
    unlisted: step(
        { folder: z.string().max(1024) },
        (session, input) => checkout.sessionUnlisted(session, input.folder),
        { read: true }
    ),
    status: step({}, (session) => checkout.sessionGitStatus(session), { read: true }),
    paths: step({ step: z.enum(GIT_STEPS), paths }, checkout.gitPaths, { maxBody: PATHS_BODY }),
    message: step({ all: z.boolean(), amend: z.boolean() }, (session, input, userId) =>
        writeCommitMessage(userId, session, input)
    ),
    pullText: step(
        { base: z.string().trim().min(1).max(255), template: z.string().max(60_000) },
        (session, input, userId) => writePullText(userId, session, input),
        { maxBody: FILE_BODY }
    ),
    commit: step(
        { message: z.string().trim().min(1).max(10_000), all: z.boolean(), amend: z.boolean() },
        checkout.commitSession
    ),
    branches: step({}, (session) => checkout.sessionBranches(session), { read: true }),
    switch: step(
        { name: z.string().trim().min(1).max(255), create: z.boolean() },
        checkout.switchSessionBranch
    ),
    blame: step({ path }, (session, input) => checkout.sessionBlame(session, input.path), {
        read: true
    }),
    history: step(
        { skip: z.number().int().min(0).max(1_000_000) },
        (session, input) => checkout.sessionHistory(session, input.skip),
        { read: true }
    ),
    show: step(
        { commit: z.string().regex(/^[0-9a-f]{4,40}$/) },
        (session, input) => checkout.sessionCommit(session, input.commit),
        { read: true }
    ),
    // Ends a process, so only whoever started the session may.
    stopPort: step(
        { port: z.number().int().min(1).max(65535) },
        async (session, input, userId) => {
            if (session.ownerId !== userId) return { ok: false, problem: "missing" };
            // On a server itself the port may belong to anything else running there.
            if (session.place !== "local") return { ok: false, problem: "failed" };
            try {
                const ran = await runInSession(session.id, stopPortScript(input.port));
                return { ok: ran.output.trim().endsWith("stopped") };
            } catch (error) {
                console.error(`[agent-session] ${session.id}: could not stop a port:`, error);
                return { ok: false, problem: "unreachable" };
            }
        }
    ),
    notebook: step(
        {
            path,
            since: z
                .object({ kernel: z.string().max(100), turn: z.number().int().min(0) })
                .optional()
        },
        notebookState,
        { read: true }
    ),
    runNotebook: step({ path, step: notebookStepSchema }, stepNotebook, { maxBody: FILE_BODY }),
    repos: step({}, (session) => extras.extraRepoStates(session), { read: true }),
    // A pull request of another repository; the first one's has its own screen.
    pull: step(
        { title: z.string().trim().min(1).max(256), body: z.string().max(60_000) },
        (session, input, userId) =>
            session.repoDir
                ? extras.openExtraPull(session, userId, input)
                : Promise.resolve({ ok: false, problem: "missing" })
    ),
    bring: step({ step: z.enum(BRING_STEPS) }, (session, input) =>
        checkout.bringSession(session, input.step)
    ),
    unbring: step(
        {
            from: z.string().regex(/^[0-9a-f]{40,64}$/),
            to: z.string().regex(/^[0-9a-f]{40,64}$/)
        },
        (session, input) => checkout.unbringSession(session, input.from, input.to)
    ),
    halfway: step({ step: z.enum(HALFWAY_STEPS) }, (session, input) =>
        checkout.halfwaySession(session, input.step)
    ),
    sync: step({ step: z.enum(SYNC_STEPS) }, (session, input) =>
        checkout.syncSession(session, input.step)
    )
};

export async function POST(
    request: Request,
    { params }: { params: Promise<{ op: string }> }
): Promise<Response> {
    const { op } = await params;
    const run = Object.hasOwn(STEPS, op) ? STEPS[op] : undefined;
    // i18n-ignore: a status body no screen shows
    if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return run(request);
}
