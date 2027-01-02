/**
 * Answers to `work.save`: commits what a session left in its worktree on this
 * computer and pushes it to the session's branch, what a container session does
 * with the script in `session-work.ts`.
 *
 * The push uses the git sign-in this computer already cloned the repository
 * with, so no credential travels here. Never forced, never to the default
 * branch, and never a window asking somebody to sign in: nobody may be there.
 */

import type { Checkout, GitOutput, GitReadOptions } from "./workspace";
import type { WorkSaveAnswer, WorkSaveRequest } from "../../../../../dashboard/packages/core/src/runner-protocol";

export type SaveGit = (args: string[], options: GitReadOptions) => Promise<GitOutput>;

const OUTPUT_BYTES = 16 * 1024;
const GIT_TIMEOUT_MS = 60_000;
const PUSH_TIMEOUT_MS = 150_000;

const text = (output: GitOutput) => output.stdout.toString("utf8").trim();

export async function saveWork(checkout: Checkout | null, request: WorkSaveRequest, git: SaveGit): Promise<WorkSaveAnswer> {
    if (!checkout) return { kind: "missing" };
    const env = { ...checkout.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_LITERAL_PATHSPECS: "1" };
    const g = (args: string[], timeoutMs = GIT_TIMEOUT_MS) =>
        git(["-c", "safe.directory=*", ...args], { cwd: checkout.workdir, env, maxBytes: OUTPUT_BYTES, timeoutMs });

    if ((await g(["rev-parse", "--git-dir"])).code !== 0) return { kind: "missing" };
    const status = await g(["status", "--porcelain"]);
    if (status.code !== 0) return { kind: "failed" };
    if (status.total > 0) {
        if ((await g(["add", "-A"])).code !== 0) return { kind: "failed" };
        // Nothing staged is a change git does not count, such as line endings.
        if ((await g(["diff", "--cached", "--quiet"])).code !== 0) {
            const named = text(await g(["config", "user.email"])) !== "";
            const who = named ? [] : ["-c", "user.name=Polaris", "-c", "user.email=agent@polaris.invalid"];
            // A signature may need somebody to type a passphrase.
            const commit = await g([...who, "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", request.message]);
            if (commit.code !== 0) return { kind: "failed" };
        }
    }
    const ahead = await g(["rev-list", "--count", "HEAD", "--not", "--remotes"]);
    if (ahead.code !== 0) return { kind: "failed" };
    const commits = Number.parseInt(text(ahead), 10) || 0;
    if (commits === 0) return { kind: "clean" };

    const main = text(await g(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).replace(/^origin\//, "");
    if (request.branch === request.defaultBranch || request.branch === main) return { kind: "refused", commits };
    const pushed = await g(["push", "--quiet", "origin", `HEAD:refs/heads/${request.branch}`], PUSH_TIMEOUT_MS);
    if (pushed.code === 0) return { kind: "pushed", commits };
    // git answers 1 for a branch that was refused, by the remote or by a hook of
    // this computer's, and 128 when it never got in.
    return { kind: pushed.code === 1 ? "rejected" : "noauth", commits };
}
