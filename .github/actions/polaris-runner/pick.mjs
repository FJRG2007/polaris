// Written by Polaris (Apps > Runners). It answers one question for the jobs that
// follow it: GitHub's machines, or this repository's Polaris runners.
//
// The repository's POLARIS_CI variable holds what was chosen on that screen and
// whether the runners are up. Self-hosted is only ever answered for a run that
// cannot execute a stranger's code, while the runners are up; anything unreadable
// answers GitHub's machines. Nothing here helps while GitHub Actions itself is
// down: self-hosted runners take their jobs from the same service.

import { pathToFileURL } from "node:url";
import { appendFileSync, readFileSync } from "node:fs";

/** How long a job waits for a GitHub machine before the queue counts as starved. */
export const STARVED_AFTER_MS = 10 * 60 * 1000;

const LABEL = /^polaris[a-z0-9._-]{0,60}$/;
const MODES = new Set(["github", "failover", "primary", "balance"]);
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * Whether nothing a stranger wrote can run here: a push to the default branch or
 * a tag, a run started by hand (which takes write access), or a pull request from
 * a branch of this repository by somebody with write access. Never a fork, never
 * `pull_request_target`, never a bot's update branch (it carries new third-party
 * code nobody has read).
 */
export function trusted({ event, ref, repository, payload }) {
    if (event === "workflow_dispatch") return true;
    if (event === "push") {
        const main = payload?.repository?.default_branch;
        return ref.startsWith("refs/tags/") || (Boolean(main) && ref === `refs/heads/${main}`);
    }
    if (event !== "pull_request") return false;
    const pr = payload?.pull_request;
    return (
        Boolean(repository) &&
        pr?.head?.repo?.full_name === repository &&
        pr?.base?.repo?.full_name === repository &&
        WRITERS.has(pr?.author_association) &&
        pr?.user?.type === "User"
    );
}

/** The variable as written by Polaris, or null. `workflow` picks that file's own
 *  choice when it has one. */
export function readChoice(raw, workflow, now) {
    try {
        const value = JSON.parse(raw);
        const mode = value.workflows?.[workflow] ?? value.mode;
        if (!LABEL.test(value.label) || !MODES.has(mode)) return null;
        // `until` is a lease Polaris renews while its runners are up.
        if (!(Number(value.until) * 1000 > now)) return null;
        const vm = LABEL.test(value.vm ?? "") ? value.vm : "";
        return {
            label: value.label,
            vm,
            mode,
            free: Number(value.free) || 0,
            waiting: Number(value.waiting) || 0,
            hosted: value.hosted === true
        };
    } catch {
        return null;
    }
}

const waitedMs = (from, to) => Date.parse(to ?? "") - Date.parse(from ?? "");

/** Whether this job itself sat in the queue past the threshold. */
export function waitedTooLong(jobs, runnerName) {
    const own = jobs.find((job) => job.status === "in_progress" && job.runner_name === runnerName);
    return own ? waitedMs(own.created_at, own.started_at) >= STARVED_AFTER_MS : false;
}

/** Whether a Linux job was cancelled after waiting, without ever getting a machine. */
export function cancelledUnserved(jobs) {
    return jobs.some(
        (job) =>
            job.conclusion === "cancelled" &&
            !job.runner_name &&
            (job.labels ?? []).some((label) => label.startsWith("ubuntu-")) &&
            waitedMs(job.created_at, job.completed_at) >= STARVED_AFTER_MS
    );
}

/** The label for this run's jobs that need a container engine: the virtual
 *  machines, and only when the run goes to Polaris at all. */
export function vmLabel(label, raw, workflow, now) {
    return label ? (readChoice(raw, workflow, now)?.vm ?? "") : "";
}

/** The self-hosted label for this run, or "" for GitHub's machines. */
export async function pick({ raw, workflow, context, attempt, runnerName, listJobs, queuedRuns, now }) {
    if (!trusted(context)) return "";
    const choice = readChoice(raw, workflow, now);
    if (!choice) return "";
    // `hosted`: the pool's group puts GitHub next, so only a starved run leaves it.
    if (choice.mode === "primary" && !choice.hosted) return choice.label;
    if (choice.mode === "github") return "";
    try {
        if (choice.mode === "balance" && !choice.hosted) {
            return choice.free > 0 && (await queuedRuns()) > choice.waiting ? choice.label : "";
        }
        if (waitedTooLong(await listJobs(attempt), runnerName)) return choice.label;
        if (attempt > 1 && cancelledUnserved(await listJobs(attempt - 1))) return choice.label;
    } catch (error) {
        console.log(`Could not read the queue, so staying on GitHub's machines: ${error.message}`);
    }
    return "";
}

async function main() {
    const env = process.env;
    let payload = {};
    try {
        payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    } catch {
        // No payload reads as untrusted.
    }
    const api = async (path) => {
        const res = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/${path}`, {
            headers: { authorization: `Bearer ${env.INPUT_TOKEN}`, accept: "application/vnd.github+json" },
            signal: AbortSignal.timeout(15_000)
        });
        if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
        return res.json();
    };
    const now = Date.now();
    const workflow = (env.GITHUB_WORKFLOW_REF ?? "").split("@")[0].split("/").pop();
    const label = await pick({
        raw: env.INPUT_CHOICE ?? "",
        // owner/repo/.github/workflows/<file>@ref
        workflow,
        context: {
            event: env.GITHUB_EVENT_NAME,
            ref: env.GITHUB_REF ?? "",
            repository: env.GITHUB_REPOSITORY,
            payload
        },
        attempt: Number(env.GITHUB_RUN_ATTEMPT) || 1,
        runnerName: env.RUNNER_NAME,
        listJobs: async (attempt) =>
            (await api(`runs/${env.GITHUB_RUN_ID}/attempts/${attempt}/jobs?per_page=100`)).jobs ?? [],
        queuedRuns: async () => (await api("runs?status=queued&per_page=1")).total_count ?? 0,
        now
    });
    console.log(label ? `Running on ${label}.` : "Running on GitHub's machines.");
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `label=${label}\nvm_label=${vmLabel(label, env.INPUT_CHOICE ?? "", workflow, now)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
