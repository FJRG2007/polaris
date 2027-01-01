/**
 * A session's other repositories, by hand: which of them are on its machine,
 * the checkout steps pointed at one of them, and its pull request. The agent's
 * own git reaches them through the session's credential helper.
 */

import { prisma } from "@polaris/db";
import * as extra from "./extra-repos";
import * as scripts from "./checkout-scripts";
import * as github from "@/lib/github-service";
import * as checkout from "./session-checkout";
import type { SessionView } from "./session-service";
import { githubAppUserTokenFor, githubTokenForUser } from "@/lib/github-access";

export interface ExtraState {
    readonly dir: string;
    readonly repo: string;
    /** Why it is not there; null when it is. */
    readonly problem: extra.ExtraProblem | null;
}

/** The session as one of its other repositories sees it: that folder, that
 *  repository and no base branch of the first one's. Null for a folder the
 *  session does not have. */
export function extraView(session: SessionView, dir: string): SessionView | null {
    const found = session.extraRepos?.find((each) => each.dir === dir);
    return found ? { ...session, repoDir: found.dir, repoFullName: found.repo, baseRef: "" } : null;
}

export async function extraRepoStates(
    session: SessionView
): Promise<checkout.CheckoutAnswer<{ repos: ExtraState[] }>> {
    const repos = session.extraRepos ?? [];
    if (!repos.length) return { ok: true, repos: [] };
    const ran = await checkout.run(
        session,
        (workdir) =>
            scripts.extraStateScript(
                workdir,
                repos.map((each) => each.dir)
            ),
        false
    );
    if ("problem" in ran) return { ok: false, problem: ran.problem };
    const said = new Map(
        ran.said.after.split("\n").map((line) => {
            const [dir = "", word = ""] = line.trim().split(" ");
            return [dir, word] as const;
        })
    );
    return {
        ok: true,
        repos: repos.map(({ dir, repo }) => ({
            dir,
            repo,
            problem:
                said.get(dir) === "ok"
                    ? null
                    : (extra.EXTRA_PROBLEMS.find((each) => each === said.get(dir)) ?? "failed")
        }))
    };
}

export const EXTRA_PULL_PROBLEMS = ["noAuth", "noChanges", "missing", "github"] as const;
export type ExtraPullProblem = (typeof EXTRA_PULL_PROBLEMS)[number];

export type ExtraPullAnswer =
    | { readonly ok: true; readonly number: number; readonly url: string; readonly existing: boolean }
    | { readonly ok: false; readonly problem: ExtraPullProblem | checkout.CheckoutProblem };

/**
 * Push the branch one of the other repositories is on and open its pull request
 * into that repository's default branch, as the person asking and with no
 * sign-in but theirs. The session keeps the pull request of its first
 * repository; this one is only linked in the answer.
 */
export async function openExtraPull(
    view: SessionView,
    userId: string,
    draft: { title: string; body: string }
): Promise<ExtraPullAnswer> {
    const [owner = "", repo = ""] = view.repoFullName.split("/");
    const token =
        (await githubAppUserTokenFor(userId, owner, repo).catch(() => null)) ??
        (await githubTokenForUser(userId, owner).catch(() => null));
    if (!token) return { ok: false, problem: "noAuth" };

    const status = await checkout.sessionGitStatus(view);
    if (!status.ok) return { ok: false, problem: status.problem };
    const head = status.status.branch;
    if (!head) return { ok: false, problem: "detached" };
    const base = await github.repoDefaultBranch(owner, repo, token);
    if (!base) return { ok: false, problem: "github" };
    if (base === head) return { ok: false, problem: "noChanges" };

    const pushed = await checkout.syncSession(view, "push");
    if (!pushed.ok) return { ok: false, problem: pushed.problem };

    const found = await github.pullRequestsForBranch(owner, repo, head, token);
    const open = found?.find((pull) => pull.state === "open");
    if (open) return { ok: true, number: open.number, url: open.url, existing: true };
    const made = await github.createPullRequest(owner, repo, { head, base, ...draft }, token);
    if (made.ok)
        return { ok: true, number: made.pull.number, url: made.pull.url, existing: false };
    return {
        ok: false,
        problem:
            made.reason === "noChanges" || made.reason === "missing" ? made.reason : "github"
    };
}

/** Whether pushing is off for the repository this view is of, as the owner set
 *  it where they connected it. "disabled" when it cannot be read. */
export async function extraPushSetting(session: SessionView): Promise<string | null> {
    if (!session.ownerId) return null;
    const row = await prisma.agentRepo
        .findFirst({
            where: { ownerId: session.ownerId, repoFullName: session.repoFullName },
            select: { push: true }
        })
        .catch(() => ({ push: "disabled" as const }));
    return row?.push ?? null;
}
