/**
 * Claude Code's `EnterWorktree` and `ExitWorktree`
 * (https://code.claude.com/docs/en/worktrees), and the worktree an Agent
 * call with `isolation: "worktree"` runs in.
 *
 * A worktree is made under the repository's `.claude/worktrees/<name>` on a
 * new branch `worktree-<name>` from HEAD, so it stays inside the workspace
 * the file tools are confined to, and the folder is added to the
 * repository's own `info/exclude` so the main checkout does not list it as
 * untracked. Leaving one keeps it, or removes it - refused while it holds
 * uncommitted changes or commits that are not on the branch it started from,
 * unless `discard_changes` says to drop them.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import * as path from "node:path";
import type { Workspace } from "@/lib/polar/native/workspace";
import type { NativeTool, SessionState, ToolOutput } from "@/lib/polar/native/tools";

export interface WorktreeState {
    readonly path: string;
    readonly branch: string;
    /** The commit it started from, to tell its own commits apart. */
    readonly base: string;
    /** Where the shell was before entering it. */
    readonly original: string;
    /** Whether this session made it (and so may remove it). */
    readonly created: boolean;
}

const fail = (text: string): ToolOutput => ({ text, isError: true });
const ok = (text: string): ToolOutput => ({ text });

const WORKTREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

async function git(ws: Workspace, cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
    const result = await ws.exec(["git", ...args], { cwd, timeoutMs: 60_000 });
    return { ok: result.code === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

/** A name for a new worktree: the one given, cleaned, or a fresh one. Pure. */
export function worktreeName(given: string | undefined, now: number = Date.now()): string {
    const cleaned = (given ?? "")
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/^[-.]+|-+$/g, "")
        .slice(0, 64);
    return WORKTREE_NAME.test(cleaned) ? cleaned : `wt-${now.toString(36)}`;
}

/** Makes a worktree of the repository `cwd` is in. */
export async function createWorktree(ws: Workspace, cwd: string, name: string): Promise<{ path: string; branch: string; base: string } | { error: string }> {
    const top = await git(ws, cwd, ["rev-parse", "--show-toplevel"]);
    if (!top.ok) return { error: "Not inside a git repository, so there is no worktree to make." };
    const root = path.resolve(top.out);
    const base = await git(ws, root, ["rev-parse", "HEAD"]);
    if (!base.ok) return { error: "The repository has no commit yet; make one before creating a worktree." };
    const target = path.join(root, ".claude", "worktrees", name);
    if (await ws.stat(target)) return { error: `${target} already exists. Pick another name, or enter it with path.` };
    const branch = `worktree-${name}`;
    const added = await git(ws, root, ["worktree", "add", "-b", branch, target, "HEAD"]);
    if (!added.ok) return { error: `git worktree add failed: ${added.err.slice(0, 500) || "unknown error"}` };
    // Keep the main checkout from listing the worktrees folder as untracked.
    const common = await git(ws, root, ["rev-parse", "--git-common-dir"]);
    if (common.ok) {
        const exclude = path.resolve(root, common.out, "info", "exclude");
        const current = (await ws.readFile(exclude).catch(() => Buffer.alloc(0))).toString("utf8");
        if (!current.split(/\r?\n/).includes(".claude/worktrees/")) {
            await ws.writeFile(exclude, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.claude/worktrees/\n`).catch(() => undefined);
        }
    }
    return { path: target, branch, base: base.out };
}

/** What would be lost by removing a worktree: uncommitted files and commits
 *  past its base. Empty when nothing. */
export async function worktreeWork(ws: Workspace, tree: Pick<WorktreeState, "path" | "base">): Promise<string[]> {
    const status = await git(ws, tree.path, ["status", "--porcelain"]);
    const commits = await git(ws, tree.path, ["rev-list", "--count", `${tree.base}..HEAD`]);
    const out: string[] = [];
    if (!status.ok) out.push("its status could not be read");
    else if (status.out) out.push(`${status.out.split("\n").length} changed or untracked files`);
    if (commits.ok && Number(commits.out) > 0) out.push(`${commits.out} commits not on the branch it started from`);
    return out;
}

/** Removes a worktree and its branch. */
export async function removeWorktree(ws: Workspace, tree: Pick<WorktreeState, "path" | "branch">): Promise<string | null> {
    const top = await git(ws, path.dirname(path.dirname(path.dirname(tree.path))), ["rev-parse", "--show-toplevel"]);
    const root = top.ok ? top.out : ws.root;
    const removed = await git(ws, root, ["worktree", "remove", "--force", tree.path]);
    if (!removed.ok) return `git worktree remove failed: ${removed.err.slice(0, 500)}`;
    await git(ws, root, ["branch", "-D", tree.branch]);
    return null;
}

const enterInput = z.object({
    name: z.string().trim().max(64).optional().describe("Optional name for a new worktree. A random name is used when omitted."),
    path: z.string().trim().max(4096).optional().describe("The path of an existing worktree under .claude/worktrees/ to switch into, instead of creating one.")
});

export const enterWorktreeTool: NativeTool<z.infer<typeof enterInput>> = {
    name: "EnterWorktree",
    description: [
        "Creates an isolated git worktree and switches the session into it, or switches into an existing worktree under .claude/worktrees/ with path.",
        "Use it only when the user asks to work in a worktree, or for changes that must stay apart from the main checkout until reviewed.",
        "The new worktree is at .claude/worktrees/<name> on a new branch worktree-<name> from HEAD. Leave it with ExitWorktree."
    ].join("\n"),
    schema: enterInput,
    gate: "none",
    writes: true,
    async run(input, { ws, state }) {
        if (input.path) {
            const target = path.resolve(state.cwd, input.path);
            if (!target.split(path.sep).join("/").includes("/.claude/worktrees/")) return fail("Only a worktree under .claude/worktrees/ can be entered by path.");
            const listed = await git(ws, state.cwd, ["worktree", "list", "--porcelain"]);
            const trees = listed.out.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => path.resolve(line.slice(9)));
            if (!trees.includes(target)) return fail(`${target} is not a worktree of this repository.`);
            const head = await git(ws, target, ["rev-parse", "HEAD"]);
            const branch = await git(ws, target, ["rev-parse", "--abbrev-ref", "HEAD"]);
            state.worktree = { path: target, branch: branch.out, base: head.out, original: state.worktree?.original ?? state.cwd, created: false };
            state.cwd = target;
            return ok(`Switched to the worktree at ${target} (branch ${branch.out}). The session's folder is now ${target}.`);
        }
        if (state.worktree) return fail(`Already in the worktree ${state.worktree.path}. Leave it with ExitWorktree first, or switch to another with path.`);
        const name = worktreeName(input.name);
        const made = await createWorktree(ws, state.cwd, name);
        if ("error" in made) return fail(made.error);
        state.worktree = { ...made, original: state.cwd, created: true };
        state.cwd = made.path;
        return ok(`Created a worktree at ${made.path} on branch ${made.branch} and switched into it. The session's folder is now ${made.path}; leave with ExitWorktree.`);
    }
};

const exitInput = z.object({
    action: z.enum(["keep", "remove"]).describe('"keep" leaves the worktree and its branch on disk; "remove" deletes both.'),
    discard_changes: z.boolean().optional().describe("With remove: delete it even though it holds uncommitted changes or new commits. Only when the user agreed to lose them.")
});

export const exitWorktreeTool: NativeTool<z.infer<typeof exitInput>> = {
    name: "ExitWorktree",
    description: [
        "Leaves the worktree EnterWorktree switched into and returns the session to the folder it came from.",
        'action "keep" leaves the worktree and its branch; "remove" deletes them, and is refused while the worktree holds uncommitted changes or new commits unless discard_changes is true.'
    ].join("\n"),
    schema: exitInput,
    gate: "edit",
    writes: true,
    async run(input, { ws, state }) {
        const tree = state.worktree;
        if (!tree) return fail("The session is not in a worktree.");
        if (input.action === "remove") {
            if (!tree.created) return fail("This worktree was not made in this session; leave it with keep.");
            const work = await worktreeWork(ws, tree);
            if (work.length && !input.discard_changes) {
                return fail(`The worktree holds ${work.join(" and ")}. Commit or push them, leave it with keep, or remove it with discard_changes if the user agreed to lose them.`);
            }
            const failed = await removeWorktree(ws, tree);
            if (failed) return fail(failed);
        }
        state.cwd = tree.original;
        state.worktree = null;
        return ok(`${input.action === "remove" ? `Removed the worktree ${tree.path} and its branch ${tree.branch}` : `Left the worktree ${tree.path} (branch ${tree.branch}) in place`}. The session's folder is ${tree.original} again.`);
    }
};

/** The session's worktree line for the status and the prompt. */
export function worktreeLine(state: SessionState): string | null {
    return state.worktree ? `${state.worktree.path} (branch ${state.worktree.branch})` : null;
}
