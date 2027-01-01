/**
 * A session's branch named again from its work, by the person's helper model,
 * when they ask. Only a branch that is nowhere but in the session's checkout:
 * one already pushed has other people's references to it. Server-only.
 */

import { prisma } from "@polaris/db";
import { machineOf } from "./session-review";
import { helperTitle } from "./session-title";
import { runInSession } from "./session-runtime";
import type { SessionView } from "./session-service";
import { shellPath, shellQuote } from "./session-hooks";
import { createdSessionBranch } from "./session-branch";
import { branchPrefixOf } from "@/lib/polar/branch-prefix";

export type RenameProblem = "pushed" | "moved" | "noModel" | "unreachable";

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/** A name for the branch from what has been committed on it, or why none. */
export async function proposeBranch(
    session: SessionView,
    userId: string
): Promise<{ name: string } | { problem: RenameProblem }> {
    const { workdir } = await machineOf(session.id);
    const log = await runInSession(
        session.id,
        `cd ${shellPath(workdir)} && git log --no-merges --format=%s -n 20 HEAD --not --remotes`
    );
    const work = log.code === 0 ? log.output.trim().slice(0, 2000) : "";
    const title = await helperTitle(userId, session.title, work || session.title);
    if (!title) return { problem: "noModel" };
    const prefix = await branchPrefixOf(userId);
    return { name: createdSessionBranch(session.id, session.repoId, title, prefix) };
}

/** The shell that renames it, saying one word. Pure. */
export function renameScript(
    workdir: string,
    from: string,
    to: string,
    /** The session's other repositories, cloned beside the checkout on the same
     *  branch: each still on it and unpushed takes the new name too. */
    extraDirs: readonly string[] = []
): string {
    return [
        `cd ${shellPath(workdir)} 2>/dev/null || { echo polaris-rename unreachable; exit 0; }`,
        `from=${shellQuote(from)}`,
        `to=${shellQuote(to)}`,
        '[ "$(git symbolic-ref --quiet --short HEAD)" = "$from" ] || { echo polaris-rename moved; exit 0; }',
        'git rev-parse --verify --quiet "refs/remotes/origin/$from" >/dev/null && { echo polaris-rename pushed; exit 0; }',
        'git branch -m "$from" "$to" || { echo polaris-rename unreachable; exit 0; }',
        ...extraDirs.map((dir) => {
            const git = `git -C ${shellQuote(`../${dir}`)}`;
            return `[ "$(${git} symbolic-ref --quiet --short HEAD 2>/dev/null)" = "$from" ] && ! ${git} rev-parse --verify --quiet "refs/remotes/origin/$from" >/dev/null && ${git} branch -m "$from" "$to"`;
        }),
        "echo polaris-rename done"
    ].join("\n");
}

export async function renameBranch(
    session: SessionView,
    to: string
): Promise<{ done: true } | { problem: RenameProblem }> {
    if (!BRANCH.test(to) || to.includes("..") || session.pullRequest)
        return { problem: session.pullRequest ? "pushed" : "unreachable" };
    const { workdir } = await machineOf(session.id);
    // The branch the session works on. `workBranch` is only written when a
    // finished session's work is held, so it says nothing about a live one.
    if (!session.branch) return { problem: "moved" };
    const others = (session.extraRepos ?? []).map((each) => each.dir);
    const ran = await runInSession(session.id, renameScript(workdir, session.branch, to, others));
    const word = /polaris-rename (\w+)/.exec(ran.output)?.[1];
    if (word !== "done")
        return { problem: word === "pushed" || word === "moved" ? word : "unreachable" };
    await prisma.agentSession.update({ where: { id: session.id }, data: { branch: to } });
    return { done: true };
}
