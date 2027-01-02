/**
 * Registering self-hosted runners with GitHub.
 *
 * This is the GitHub half of the Actions system: it turns "run jobs on my own
 * server" into a runner GitHub will hand work to. It authenticates through
 * whichever method the operator already connected (App installation token or
 * PAT), so nothing here knows or cares which one is in use.
 *
 * Every runner is registered just-in-time and ephemeral. `generate-jitconfig`
 * returns a configuration good for one runner that de-registers itself after a
 * single job, which means no long-lived credential is ever written to the
 * machine's disk. The alternative - a registration token and `config.sh` - leaves
 * a credential file behind that is exactly what gets stolen when a job on a
 * self-hosted runner turns out to be hostile.
 *
 * A GitHub App is the better of the two connections here: it can hold the narrow
 * organization runner permission instead of blanket repository administration,
 * its tokens expire on their own, and it is not tied to one person's account.
 */

import { getGithubStatus, githubApiToken, listGithubInstallations } from "@/lib/github-service";
import { evaluateRunnerAccess, normalizeRunnerLabels, type RunnerTargetKind } from "@polaris/core";
import { staleWhileRevalidate } from "@polaris/core/stale-while-revalidate";

const API = "https://api.github.com";

/** The default runner group. Named groups are an Enterprise/Team feature; every
 *  account has group 1, so that is what an unconfigured pool registers into. */
const DEFAULT_RUNNER_GROUP = 1;

function apiHeaders(token: string): HeadersInit {
    return {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "polaris"
    };
}

/** Where a runner is being registered. A repo scope needs both parts. */
export interface RunnerTarget {
    scope: RunnerTargetKind;
    owner: string;
    /** Required for `repo`, ignored for `org`. */
    repo?: string;
}

/** The REST path prefix for a target's runner endpoints. */
function runnersPath(target: RunnerTarget): string {
    return target.scope === "org"
        ? `/orgs/${encodeURIComponent(target.owner)}/actions/runners`
        : `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo ?? "")}/actions/runners`;
}

/** How a target reads in a message to the operator. */
function describe(target: RunnerTarget): string {
    return target.scope === "org" ? `the ${target.owner} organization` : `${target.owner}/${target.repo}`;
}

/**
 * Turn a GitHub refusal into something that says what to change. A 403 here is
 * almost always the missing runner permission, and the generic "Resource not
 * accessible by integration" that GitHub returns for it helps nobody.
 */
function accessError(status: number, target: RunnerTarget): Error {
    if (status === 403) {
        return new Error(
            target.scope === "org"
                ? `Polaris is not allowed to manage runners for ${target.owner}. Grant the connection the organization "Self-hosted runners: Read and write" permission.`
                : `Polaris is not allowed to manage runners on ${describe(target)}. Grant the connection "Administration: Read and write" on that repository, or register at the organization level instead.`
        );
    }
    if (status === 404) {
        return new Error(`Polaris cannot see ${describe(target)}. Check the GitHub App is installed there.`);
    }
    if (status === 401) return new Error("GitHub rejected the stored credentials. Reconnect it under Integrations.");
    return new Error(`GitHub returned ${status} managing runners on ${describe(target)}`);
}

async function tokenFor(target: RunnerTarget): Promise<string> {
    const token = await githubApiToken(target.owner);
    if (!token) throw new Error("GitHub is not connected");
    return token;
}

/** A registration good for exactly one runner, one job. */
export interface JitRunnerConfig {
    /** GitHub's id for the runner row, so it can be removed if it never starts. */
    runnerId: number;
    name: string;
    /** Base64 blob passed to the runner as `--jitconfig`. Treat as a secret: it
     *  authenticates as this runner until it is used or removed. */
    encodedConfig: string;
}

/**
 * Mint an ephemeral runner registration. The name must be unique for the target,
 * so callers pass one derived from the pool and the job rather than a fixed
 * string - GitHub refuses a name that is already taken.
 */
export async function createRunnerJitConfig(
    target: RunnerTarget,
    input: { name: string; labels: string[]; workFolder?: string }
): Promise<JitRunnerConfig> {
    if (target.scope === "repo" && !target.repo) throw new Error("A repository is required");
    const labels = normalizeRunnerLabels(input.labels);
    if (labels.length === 0) throw new Error("A runner needs at least one label");

    const token = await tokenFor(target);
    const res = await fetch(`${API}${runnersPath(target)}/generate-jitconfig`, {
        method: "POST",
        headers: { ...apiHeaders(token), "content-type": "application/json" },
        body: JSON.stringify({
            name: input.name,
            runner_group_id: DEFAULT_RUNNER_GROUP,
            labels,
            work_folder: input.workFolder ?? "_work"
        }),
        cache: "no-store"
    });
    if (!res.ok) throw accessError(res.status, target);

    const body = (await res.json()) as { runner?: { id?: number; name?: string }; encoded_jit_config?: string };
    if (!body.encoded_jit_config || typeof body.runner?.id !== "number") {
        throw new Error("GitHub did not return a runner configuration");
    }
    return {
        runnerId: body.runner.id,
        name: body.runner.name ?? input.name,
        encodedConfig: body.encoded_jit_config
    };
}

/** One runner as GitHub currently sees it. */
export interface GithubRunner {
    id: number;
    name: string;
    status: string;
    busy: boolean;
    labels: string[];
}

/** Runners registered on a target, so Polaris can reconcile against reality
 *  rather than trusting its own record of what it started. */
export async function listGithubRunners(target: RunnerTarget): Promise<GithubRunner[]> {
    const token = await tokenFor(target);
    const res = await fetch(`${API}${runnersPath(target)}?per_page=100`, {
        headers: apiHeaders(token),
        cache: "no-store"
    });
    if (!res.ok) throw accessError(res.status, target);
    const body = (await res.json()) as {
        runners?: Array<{ id: number; name: string; status: string; busy: boolean; labels?: Array<{ name: string }> }>;
    };
    return (body.runners ?? []).map((runner) => ({
        id: runner.id,
        name: runner.name,
        status: runner.status,
        busy: runner.busy,
        labels: (runner.labels ?? []).map((label) => label.name)
    }));
}

/**
 * How many workflow runs are waiting on this repository right now.
 *
 * This is the fallback for instances GitHub cannot reach with a webhook, which is
 * most of them - a Polaris on a home network has no public address. It counts runs
 * rather than jobs: a run holds one or more jobs and listing each run's jobs would
 * triple the calls to sharpen a number that is only used to decide who gets the
 * next runner. Being one job out never changes that answer.
 *
 * Never throws. A repository that cannot be read this pass reads as no demand,
 * which costs it a turn rather than taking the whole pass down.
 */
export async function countQueuedRuns(target: RunnerTarget): Promise<number> {
    if (target.scope !== "repo" || !target.repo) return 0;
    try {
        const token = await tokenFor(target);
        const res = await fetch(
            `${API}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/actions/runs?status=queued&per_page=50`,
            { headers: apiHeaders(token), cache: "no-store" }
        );
        if (!res.ok) return 0;
        const body = (await res.json()) as { total_count?: number };
        return typeof body.total_count === "number" ? body.total_count : 0;
    } catch {
        return 0;
    }
}

/**
 * GitHub's own approval policy for pull requests from forks, which decides
 * whether a stranger's workflow starts by itself or waits for somebody to press
 * approve.
 *
 * Polaris does not enforce this - GitHub does, before a job is ever queued - and
 * that is precisely why it is worth reading. It is the layer in front of the
 * guard on the machine, and an operator serving a public repository with it set
 * to the loosest option has a gap the runner cannot close for them.
 */
export const FORK_APPROVAL_POLICIES = [
    "first_time_contributors_new_to_github",
    "first_time_contributors",
    "all_external_contributors"
] as const;
export type ForkApprovalPolicy = (typeof FORK_APPROVAL_POLICIES)[number];

/** What GitHub says about a repository, as far as running somebody else's code
 *  on your hardware is concerned. */
export interface RepoSafety {
    visibility: "public" | "private" | null;
    /** Null when the connection may not read it, which is not the same as none. */
    forkApproval: ForkApprovalPolicy | null;
}

/**
 * Read a repository's visibility and fork approval policy.
 *
 * Never throws: this runs on the reconcile pass, and a repository GitHub would
 * not answer about this minute must cost that repository a turn rather than the
 * whole pass. An unreadable answer is null, which every caller treats as "not
 * known" - and "not known" is never treated as "safe".
 */
export async function readRepoSafety(owner: string, repo: string): Promise<RepoSafety> {
    const empty: RepoSafety = { visibility: null, forkApproval: null };
    let token: string;
    try {
        token = await tokenFor({ scope: "repo", owner, repo });
    } catch {
        return empty;
    }
    const path = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

    const [repoRes, approvalRes] = await Promise.all([
        fetch(path, { headers: apiHeaders(token), cache: "no-store" }).catch(() => null),
        // Needs Administration on the repository - the same permission repository
        // runner registration needs, so a pool that works at all usually has it.
        fetch(`${path}/actions/permissions/fork-pr-contributor-approval`, {
            headers: apiHeaders(token),
            cache: "no-store"
        }).catch(() => null)
    ]);

    let visibility: RepoSafety["visibility"] = null;
    if (repoRes?.ok) {
        const body = (await repoRes.json().catch(() => null)) as { private?: boolean } | null;
        if (typeof body?.private === "boolean") visibility = body.private ? "private" : "public";
    }

    let forkApproval: ForkApprovalPolicy | null = null;
    if (approvalRes?.ok) {
        const body = (await approvalRes.json().catch(() => null)) as { approval_policy?: string } | null;
        const policy = FORK_APPROVAL_POLICIES.find((entry) => entry === body?.approval_policy);
        if (policy) forkApproval = policy;
    }

    return { visibility, forkApproval };
}

/** An installation token is good for an hour. Reused for far less, so a
 *  permission accepted on GitHub is picked up within minutes. */
const TOKEN_REUSE_MS = 5 * 60 * 1000;
const apiTokens = new Map<string, { at: number; token: Promise<string> }>();

/**
 * The token the runner features call GitHub with for one repository. Minting one
 * is a request to GitHub of its own, which used to come before every read a
 * screen made, so one is held per account for a few minutes, in memory only.
 */
export function runnerApiToken(owner: string, repo: string): Promise<string> {
    const key = owner.toLowerCase();
    const held = apiTokens.get(key);
    if (held && Date.now() - held.at < TOKEN_REUSE_MS) return held.token;
    const token = tokenFor({ scope: "repo", owner, repo });
    apiTokens.set(key, { at: Date.now(), token });
    token.catch(() => apiTokens.delete(key));
    return token;
}

/** GitHub refused the held token: the next call mints a new one. */
export function forgetRunnerApiToken(owner: string): void {
    apiTokens.delete(owner.toLowerCase());
}

/**
 * Ask GitHub to require approval before anybody outside the repository can run a
 * workflow on it. Offered where the repository page says the setting is loose,
 * because it is the half of the protection Polaris cannot provide from the
 * machine: the guard refuses a fork after GitHub has already queued it, and this
 * stops it being queued.
 */
export async function setForkApproval(owner: string, repo: string, policy: ForkApprovalPolicy): Promise<void> {
    const target: RunnerTarget = { scope: "repo", owner, repo };
    const token = await tokenFor(target);
    const res = await fetch(
        `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/permissions/fork-pr-contributor-approval`,
        {
            method: "PUT",
            headers: { ...apiHeaders(token), "content-type": "application/json" },
            body: JSON.stringify({ approval_policy: policy }),
            cache: "no-store"
        }
    );
    if (!res.ok) throw accessError(res.status, target);
}

/**
 * Remove a runner. An ephemeral runner de-registers itself after its job, so this
 * is for the ones that never got that far: a machine that died mid-job would
 * otherwise leave a row GitHub keeps queueing work onto.
 */
export async function deleteGithubRunner(target: RunnerTarget, runnerId: number): Promise<void> {
    const token = await tokenFor(target);
    const res = await fetch(`${API}${runnersPath(target)}/${runnerId}`, {
        method: "DELETE",
        headers: apiHeaders(token),
        cache: "no-store"
    });
    // Already gone is the outcome asked for, not a failure.
    if (res.status === 404) return;
    if (!res.ok) throw accessError(res.status, target);
}

/**
 * Whether the current connection can register runners, and what to change if it
 * cannot. Read before offering to add one, so the operator finds out here rather
 * than after provisioning a machine.
 *
 * A classic token announces its scopes in a response header; a fine-grained one
 * does not, which the evaluation reports as unknown rather than guessing.
 */
export async function getRunnerAccess() {
    const status = await getGithubStatus();
    if (status.method === "app") {
        return evaluateRunnerAccess({ method: "app", installations: await listGithubInstallations() });
    }
    if (status.method === "pat") {
        return evaluateRunnerAccess({ method: "pat", patScopes: await readPatScopes() });
    }
    return evaluateRunnerAccess({ method: null });
}

type RunnerAccess = Awaited<ReturnType<typeof getRunnerAccess>>;

/** The same answer for a screen: held per connection method, served at once and
 *  re-read from GitHub behind the render. The Runners page and the GitHub card
 *  on Integrations used to ask GitHub on every visit, with no timeout. Adding a
 *  runner still asks `getRunnerAccess` fresh, because that is a decision. */
const screenAccess = staleWhileRevalidate<RunnerAccess>({ freshMs: 60_000, waitMs: 4000, maxKeys: 4 });

export async function runnerAccessForScreen(): Promise<RunnerAccess | null> {
    const status = await getGithubStatus();
    return (await screenAccess.get(status.method ?? "none", () => getRunnerAccess())) ?? null;
}

/** Scopes of the stored classic token, or null when GitHub reported none (which
 *  is what a fine-grained token looks like). */
async function readPatScopes(): Promise<string[] | null> {
    const token = await githubApiToken();
    if (!token) return null;
    const res = await fetch(`${API}/user`, {
        headers: apiHeaders(token),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000)
    });
    const header = res.headers.get("x-oauth-scopes");
    if (header === null) return null;
    return header
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean);
}
