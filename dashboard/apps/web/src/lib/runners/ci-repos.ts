/**
 * A connected repository's CI, from the Runners screen: the choice it holds, the
 * workflows that follow it, the pull request that makes one follow it, and the
 * lease that says the runners are up.
 *
 * Every repository a pool serves is treated alike. The choice is read from and
 * written to GitHub; Polaris only stores what it set there itself.
 */

import { prisma } from "@polaris/db";
import { PICK_FILES } from "./pick-files";
import { parseLabels } from "./runner-labels";
import { actionsHealth, restoreActionsHealth } from "./actions-health";
import { forgetRunnerApiToken, runnerApiToken } from "@/lib/github-runners";
import { createPullRequest } from "@/lib/github-service";
import { adoptWorkflow, planWorkflow, upgradePickJob, type WorkflowPlan } from "./adopt-workflow";
import {
    CI_LABEL,
    CI_LEASE_SECONDS,
    CI_VARIABLE,
    ciWorkflowFileSchema,
    parseCiChoice,
    RUNNER_JOB_LIVE_STATES,
    type CiChoice
} from "@polaris/core";

const API = "https://api.github.com";
const MAX_WORKFLOWS = 30;
const RENEW_EVERY_MS = 5 * 60 * 1000;

/** A repository a contained or virtual-machine pool with a `polaris` label serves. */
export interface CiRepo {
    readonly key: string;
    readonly owner: string;
    readonly repo: string;
    readonly label: string;
    /** The label of a virtual-machine pool serving it, or null. */
    readonly vmLabel: string | null;
    /** Whether a pool serving it is on and reaching its machine. */
    readonly up: boolean;
    readonly free: number;
    readonly waiting: number;
}

export async function listCiRepos(ownerId?: string): Promise<CiRepo[]> {
    const pools = await prisma.runnerPool.findMany({
        where: { isolation: { in: ["container", "vm"] }, ...(ownerId ? { ownerId } : {}) },
        include: {
            targets: { orderBy: { key: "asc" } },
            jobs: { where: { state: { in: [...RUNNER_JOB_LIVE_STATES] } }, select: { state: true } }
        }
    });
    const found = new Map<string, CiRepo>();
    for (const pool of pools) {
        const label = parseLabels(pool.labels).find((entry) => CI_LABEL.test(entry));
        if (!label) continue;
        const up = pool.enabled && pool.error === null;
        const free = up ? Math.max(0, pool.maxConcurrent - pool.jobs.filter((job) => job.state === "busy").length) : 0;
        for (const target of pool.targets) {
            if (!target.repo) continue;
            const held = found.get(target.key);
            const serving = up && target.blocked === null;
            const vmLabel = pool.isolation === "vm" && serving ? label : (held?.vmLabel ?? null);
            // A contained pool's label stays the repository's own; the machine
            // pool is named beside it, for the jobs that need one.
            if (held?.up && (!serving || pool.isolation === "vm")) {
                found.set(target.key, { ...held, vmLabel });
                continue;
            }
            found.set(target.key, {
                key: target.key,
                owner: target.owner,
                repo: target.repo,
                label,
                vmLabel,
                up: serving,
                free,
                waiting: target.queued
            });
        }
    }
    return [...found.values()];
}

/** One GitHub REST call about one repository, with the token its runners use. */
export async function github(
    repo: Pick<CiRepo, "owner" | "repo">,
    path: string,
    init: RequestInit = {}
): Promise<Response> {
    const token = await runnerApiToken(repo.owner, repo.repo);
    const res = await fetch(`${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            ...(init.headers as Record<string, string> | undefined)
        },
        cache: "no-store",
        signal: init.signal ?? AbortSignal.timeout(10_000)
    });
    // `?.`: tests answer this module's calls with bare objects.
    if (res?.status === 401) forgetRunnerApiToken(repo.owner);
    return res;
}

/** The screen refreshes itself every few seconds; GitHub is asked far less often. */
const READ_TTL_MS = 60 * 1000;
const reads = new Map<string, { at: number; value: Promise<unknown> }>();

function recent<T>(key: string, read: () => Promise<T>): Promise<T> {
    const held = reads.get(key);
    if (held && Date.now() - held.at < READ_TTL_MS) return held.value as Promise<T>;
    const value = read();
    reads.set(key, { at: Date.now(), value });
    return value;
}

/** `choice` is null when the variable is not set; `denied` when the GitHub App
 *  lacks the Variables permission or GitHub did not answer. */
export function readCiChoice(repo: CiRepo): Promise<{ choice: CiChoice | null; denied: boolean }> {
    return recent(`choice:${repo.key}`, () => fetchCiChoice(repo));
}

async function fetchCiChoice(repo: CiRepo): Promise<{ choice: CiChoice | null; denied: boolean }> {
    try {
        const res = await github(repo, `/actions/variables/${CI_VARIABLE}`);
        if (res.status === 404) return { choice: null, denied: false };
        if (!res.ok) return { choice: null, denied: true };
        const body = (await res.json()) as { value?: unknown };
        return { choice: typeof body.value === "string" ? parseCiChoice(body.value) : null, denied: false };
    } catch {
        return { choice: null, denied: true };
    }
}

export async function writeCiChoice(repo: CiRepo, choice: CiChoice): Promise<boolean> {
    reads.delete(`choice:${repo.key}`);
    const body = JSON.stringify({ name: CI_VARIABLE, value: JSON.stringify(choice) });
    try {
        const res = await github(repo, `/actions/variables/${CI_VARIABLE}`, { method: "PATCH", body });
        if (res.status !== 404) return res.ok;
        return (await github(repo, "/actions/variables", { method: "POST", body })).ok;
    } catch {
        return false;
    }
}

/** The choice with the runners' current state on it. */
export function leased(choice: CiChoice, repo: CiRepo, now: number): CiChoice {
    return {
        ...choice,
        label: repo.label,
        vm: repo.vmLabel ?? undefined,
        until: repo.up ? Math.floor(now / 1000) + CI_LEASE_SECONDS : 0,
        degraded: actionsHealth(repo.key).level !== "ok",
        free: repo.free,
        waiting: repo.waiting
    };
}

/** Whether anything of this repository's may run on Polaris. */
export const movesJobs = (choice: CiChoice) =>
    [choice.mode, ...Object.values(choice.workflows)].some((mode) => mode !== "github");

const renewals = new Map<string, { at: number; state: string; moves: boolean }>();

/** The repositories that chose to use their runners, as last read. */
export const optedInRepos = (): Set<string> =>
    new Set([...renewals].filter(([, entry]) => entry.moves).map(([key]) => key));

/** Tell every repository that opted in whether its runners are up and whether
 *  GitHub's machines are serving: at once when either changes, and otherwise
 *  often enough that the lease never runs out. A Polaris that stops doing this
 *  is read as down once it does. */
export async function renewCiLeases(now = Date.now()): Promise<void> {
    await restoreActionsHealth();
    const repos = await listCiRepos();
    await releaseDecide(new Set(repos.map((repo) => repo.key)), now);
    for (const repo of repos) {
        const state = `${repo.up}:${actionsHealth(repo.key).level !== "ok"}`;
        const held = renewals.get(repo.key);
        if (held && held.state === state && now - held.at < RENEW_EVERY_MS) continue;
        const { choice, denied } = await readCiChoice(repo);
        const moves = choice ? movesJobs(choice) : denied && (held?.moves ?? false);
        renewals.set(repo.key, { at: now, state, moves });
        if (choice && moves) await writeCiChoice(repo, leased(choice, repo, now));
        if (!denied) await syncDecide(repo, choice).catch(decideFailed);
    }
}

/** A choice just changed, so the next pass acts on it instead of waiting. */
export const forgetLease = (key: string): void => void renewals.delete(key);

/** Names the runner a repository's deciding job runs on. */
export const DECIDE_VARIABLE = "POLARIS_QUICK";

type Slug = Pick<CiRepo, "owner" | "repo">;

const decideFailed = (error: unknown) => console.error("polaris: could not set where a repository decides:", error);

/** The variable's value, null when unset, undefined when GitHub did not say. */
async function readDecide(repo: Slug): Promise<string | null | undefined> {
    const res = await github(repo, `/actions/variables/${DECIDE_VARIABLE}`);
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    const body = (await res.json()) as { value?: unknown };
    return typeof body.value === "string" ? body.value : undefined;
}

const recordDecide = (repoKey: string, decideLabel: string | null) =>
    prisma.runnerCiState.upsert({ where: { repoKey }, create: { repoKey, decideLabel }, update: { decideLabel } });

/**
 * While GitHub's machines are not serving, a repository that may use its own has
 * its deciding job there too: waiting for a GitHub machine to decide would leave
 * every job waiting. Never at any other time, because a Polaris that stops cannot
 * take the variable back, and the repository would wait for it instead of going
 * to GitHub. Only a value Polaris wrote itself is ever changed or removed: one
 * somebody set by hand stays.
 */
async function syncDecide(repo: CiRepo, choice: CiChoice | null): Promise<void> {
    const stuck = actionsHealth(repo.key).level !== "ok";
    const want = stuck && choice !== null && movesJobs(choice) && repo.up ? repo.label : null;
    const held = await prisma.runnerCiState.findUnique({ where: { repoKey: repo.key } });
    const ours = held?.decideLabel ?? null;
    if (!want && !ours) return;
    const current = await readDecide(repo);
    if (current === undefined) return;
    if (current !== null && current !== ours) {
        // Somebody else's value: nothing of Polaris's is left there.
        if (ours) await recordDecide(repo.key, null);
        return;
    }
    if (!want) return removeDecide(repo.key, repo, current);
    if (current === want) return;
    // Recorded first: a value written and never recorded could not be removed.
    await recordDecide(repo.key, want);
    const res = await github(
        repo,
        current === null ? "/actions/variables" : `/actions/variables/${DECIDE_VARIABLE}`,
        { method: current === null ? "POST" : "PATCH", body: JSON.stringify({ name: DECIDE_VARIABLE, value: want }) }
    );
    if (!res.ok) await recordDecide(repo.key, ours);
}

async function removeDecide(repoKey: string, repo: Slug, current: string | null): Promise<void> {
    if (current !== null) {
        const res = await github(repo, `/actions/variables/${DECIDE_VARIABLE}`, { method: "DELETE" });
        // Kept on record, so a later pass tries again.
        if (!res.ok && res.status !== 404) return;
    }
    await recordDecide(repoKey, null);
}

let releasedAt = 0;

/** A repository no pool serves any more would leave its deciding job waiting for
 *  a runner that never comes. */
async function releaseDecide(served: ReadonlySet<string>, now: number): Promise<void> {
    if (now - releasedAt < RENEW_EVERY_MS) return;
    releasedAt = now;
    const rows = await prisma.runnerCiState.findMany({ where: { decideLabel: { not: null } } });
    for (const row of rows) {
        if (served.has(row.repoKey)) continue;
        const [owner = "", repo = ""] = row.repoKey.split("/");
        try {
            const current = await readDecide({ owner, repo });
            if (current === undefined) continue;
            if (current !== null && current !== row.decideLabel) await recordDecide(row.repoKey, null);
            else await removeDecide(row.repoKey, { owner, repo }, current);
        } catch (error) {
            decideFailed(error);
        }
    }
}

export interface RepoWorkflow {
    readonly file: string;
    readonly text: string;
    readonly plan: WorkflowPlan;
}

/** The repository's workflow files and what could be moved in each, or null when
 *  GitHub would not say. */
export function listWorkflows(repo: CiRepo): Promise<RepoWorkflow[] | null> {
    return recent(`workflows:${repo.key}:${repo.vmLabel !== null}`, () => fetchWorkflows(repo));
}

async function fetchWorkflows(repo: CiRepo): Promise<RepoWorkflow[] | null> {
    try {
        const res = await github(repo, "/contents/.github/workflows");
        if (res.status === 404) return [];
        if (!res.ok) return null;
        const entries = (await res.json()) as Array<{ name?: unknown }>;
        const files = entries
            .map((entry) => String(entry.name))
            .filter((name) => ciWorkflowFileSchema.safeParse(name).success)
            .slice(0, MAX_WORKFLOWS);
        return await Promise.all(
            files.map(async (file) => {
                const content = await github(repo, `/contents/.github/workflows/${file}`);
                if (!content.ok) throw new Error(`GitHub answered ${content.status}`);
                const body = (await content.json()) as { content?: unknown };
                const text = Buffer.from(String(body.content ?? ""), "base64").toString("utf8");
                return { file, text, plan: planWorkflow(text, repo.vmLabel !== null) };
            })
        );
    } catch {
        return null;
    }
}

export type AdoptionResult = { url: string } | { error: "permission" | "nothing" | "github" };

/** Open the pull request the operator consented to: the pick action and the
 *  chosen jobs, on a branch of its own. Nothing is pushed to the default branch. */
export async function openAdoption(
    repo: CiRepo,
    chosen: ReadonlyArray<{ file: string; jobs: readonly string[] }>,
    words: { title: string; body: string }
): Promise<AdoptionResult> {
    const workflows = await listWorkflows(repo);
    if (!workflows) return { error: "github" };
    const changes = workflows.flatMap((workflow) => {
        const jobs = chosen.find((entry) => entry.file === workflow.file)?.jobs ?? [];
        const content = adoptWorkflow(workflow.text, jobs, repo.vmLabel !== null);
        return content === workflow.text ? [] : [{ path: `.github/workflows/${workflow.file}`, content }];
    });
    if (changes.length === 0) return { error: "nothing" };
    return openPull(repo, [...PICK_FILES, ...changes], words);
}

/** The pick files the default branch lacks or holds differently from what
 *  Polaris writes now, or null when GitHub would not say. */
async function stalePickFiles(repo: CiRepo): Promise<Array<(typeof PICK_FILES)[number]> | null> {
    try {
        const checked = await Promise.all(
            PICK_FILES.map(async (file) => {
                const res = await github(repo, `/contents/${file.path}`);
                if (res.status === 404) return file;
                if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
                const body = (await res.json()) as { content?: unknown };
                const text = Buffer.from(String(body.content ?? ""), "base64").toString("utf8");
                return text.replaceAll("\r\n", "\n") === file.content ? null : file;
            })
        );
        return checked.filter((file) => file !== null);
    } catch {
        return null;
    }
}

const upgradedWorkflows = (workflows: readonly RepoWorkflow[]) =>
    workflows.flatMap((workflow) => {
        const content = upgradePickJob(workflow.text);
        return content === workflow.text ? [] : [{ path: `.github/workflows/${workflow.file}`, content }];
    });

/** Whether a repository that adopted the workflow carries an older copy. */
export function pickOutdated(repo: CiRepo): Promise<boolean> {
    return recent(`outdated:${repo.key}`, async () => {
        const workflows = await listWorkflows(repo);
        if (!workflows?.some((workflow) => workflow.plan.adopted)) return false;
        return upgradedWorkflows(workflows).length > 0 || ((await stalePickFiles(repo))?.length ?? 0) > 0;
    });
}

/** Open the pull request that brings an adopted repository up to date. */
export async function openPickUpdate(repo: CiRepo, words: { title: string; body: string }): Promise<AdoptionResult> {
    const [workflows, stale] = await Promise.all([listWorkflows(repo), stalePickFiles(repo)]);
    if (!workflows || !stale) return { error: "github" };
    const files = [...stale, ...upgradedWorkflows(workflows)];
    return files.length === 0 ? { error: "nothing" } : openPull(repo, files, words);
}

async function openPull(
    repo: CiRepo,
    files: ReadonlyArray<{ path: string; content: string }>,
    words: { title: string; body: string }
): Promise<AdoptionResult> {
    const failed = (res: Response) => ({ error: res.status === 403 ? ("permission" as const) : ("github" as const) });
    const info = await github(repo, "");
    if (!info.ok) return failed(info);
    const base = String(((await info.json()) as { default_branch?: unknown }).default_branch ?? "");
    const head = await github(repo, `/git/ref/heads/${base.split("/").map(encodeURIComponent).join("/")}`);
    if (!head.ok) return failed(head);
    const sha = ((await head.json()) as { object?: { sha?: string } }).object?.sha;
    const branch = `polaris/runners-${Date.now().toString(36)}`;
    const ref = await github(repo, "/git/refs", {
        method: "POST",
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha })
    });
    if (!ref.ok) return failed(ref);

    for (const file of files) {
        const path = `/contents/${file.path}`;
        const existing = await github(repo, `${path}?ref=${encodeURIComponent(branch)}`);
        const held = existing.ok ? ((await existing.json()) as { sha?: string }).sha : undefined;
        const written = await github(repo, path, {
            method: "PUT",
            body: JSON.stringify({
                message: words.title,
                content: Buffer.from(file.content, "utf8").toString("base64"),
                branch,
                sha: held
            })
        });
        if (!written.ok) return failed(written);
    }

    const token = await runnerApiToken(repo.owner, repo.repo);
    const pull = await createPullRequest(repo.owner, repo.repo, { head: branch, base, ...words }, token);
    return pull.ok ? { url: pull.pull.url } : { error: "github" };
}
