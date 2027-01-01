/**
 * Get a waiting spare (`session-spares`) ready for the task being written: the
 * repository picked in the composer checked out and the agent installed, the two
 * longest steps left once a message is sent.
 *
 * The spare does the work behind its wait (`PREPARE_PICK`), so a message sent
 * first loses nothing, and a session for another repository simply drops it.
 * Best effort throughout: a pick this cannot prepare starts the ordinary way.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as memory from "./session-memory";
import * as commands from "./session-commands";
import { CLAUDE_ACP_WARM } from "./acp/providers";
import { sessionRepositoryToken } from "./repository-token";
import { cloneAuthHeader } from "@/lib/github-service";
import * as scoping from "@/lib/github-installation-scope";
import { handToSpare, waitingSpare } from "./session-spares";
import { githubInstallGapForRepo } from "@/lib/github-app-reach";

/** What the composer has picked, sent with each request to keep the spare. */
export const spareTaskSchema = z.object({
    /** Null for a task with no repository. */
    repoId: z.string().uuid().nullable(),
    baseRef: z
        .string()
        .trim()
        .max(250)
        .regex(/^\P{Cc}*$/u),
    cli: z.string().max(64)
});

export type SpareTask = z.infer<typeof spareTaskSchema>;

/** What each spare was last asked to prepare, so the request Code repeats while
 *  it is open mints no token and writes nothing. A cache only: a second server
 *  asking again changes nothing in the spare. */
const asked = new Map<string, string>();
const ASKED_MAX = 5_000;

/** How many times a spare whose container is still coming up is tried. */
const TRIES = 20;
const RETRY_MS = 1_000;

/**
 * The environment of one pick, by the names the session's own uses. Only what
 * the clone and the install read; everything else arrives with the claim. Null
 * when there is nothing to prepare for that agent or repository.
 */
export function prepareEnv(
    repoFullName: string,
    cloneHeader: string,
    task: Pick<SpareTask, "baseRef" | "cli">
): Record<string, string> | null {
    const cli = core.agentCliById(task.cli);
    if (!cli || (repoFullName && !memory.memoryKey(repoFullName))) return null;
    return {
        GITHUB_REPOSITORY: repoFullName,
        GIT_AUTH_HEADER: cloneHeader,
        POLARIS_BASE_REF: repoFullName ? task.baseRef : "",
        POLARIS_WORKDIR: repoFullName ? memory.repoCheckoutDir(repoFullName) : commands.AGENT_HOME,
        POLARIS_RUNAS: commands.CONTAINER_USER,
        POLARIS_HOME: commands.AGENT_HOME,
        LANG: "C.UTF-8",
        POLARIS_AGENT_BINARY: cli.binaries[0] ?? "",
        POLARIS_AGENT_INSTALL: cli.install ?? "",
        POLARIS_AGENT_WARM: task.cli === "claude" ? CLAUDE_ACP_WARM : ""
    };
}

/**
 * The repository a pick names and the header its clone goes out with, after the
 * two checks a start makes: it is this person's, and their GitHub connection
 * reaches it. Null when either says no.
 */
async function repositoryOf(
    userId: string,
    repoId: string
): Promise<{ repoFullName: string; header: string } | null> {
    const repo = await prisma.agentRepo.findFirst({
        where: { id: repoId, ownerId: userId },
        select: { repoFullName: true }
    });
    if (!repo || (await githubInstallGapForRepo(userId, repo.repoFullName))) return null;
    const token = await sessionRepositoryToken(userId, repo.repoFullName, scoping.CLONE_PERMISSIONS);
    return { repoFullName: repo.repoFullName, header: cloneAuthHeader(token) ?? "" };
}

/** Prepare this person's spare for the pick. True when the spare was told, now
 *  or before. Never throws. */
export async function prepareSpare(
    userId: string,
    task: SpareTask,
    retryMs = RETRY_MS
): Promise<boolean> {
    const key = JSON.stringify([task.repoId, task.baseRef, task.cli]);
    let spareId: string | null = null;
    try {
        const spare = await waitingSpare(userId);
        if (!spare) return false;
        if (asked.get(spare.id) === key) return true;
        if (asked.size >= ASKED_MAX) asked.clear();
        // Before the slow part, so a second request does not do it again.
        asked.set(spare.id, key);
        spareId = spare.id;

        const repo = task.repoId
            ? await repositoryOf(userId, task.repoId)
            : { repoFullName: "", header: "" };
        const env = repo && prepareEnv(repo.repoFullName, repo.header, task);
        if (!env) return false;
        for (let tries = 0; tries < TRIES; tries += 1) {
            // A newer pick is on its way, or a session took the spare.
            if (asked.get(spare.id) !== key) return false;
            if ((await waitingSpare(userId))?.id !== spare.id) return false;
            if (await handToSpare(spare, commands.PREPARE_FILE, env)) return true;
            await new Promise((resolve) => setTimeout(resolve, retryMs));
        }
    } catch (error) {
        console.error(`[agent-spare] ${userId}: the pick could not be prepared:`, error);
    }
    if (spareId && asked.get(spareId) === key) asked.delete(spareId);
    return false;
}
