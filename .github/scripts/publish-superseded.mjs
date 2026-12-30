#!/usr/bin/env node
// Has a newer publish already moved what this one is about to move?
//
//   node .github/scripts/publish-superseded.mjs <key>=<name>[,<name>...] ...
//
// Publishes overlap (dashboard-publish.yml), so the older of two can reach its
// tag last. For each key this prints `<key>=true` when a later run of the publish
// on main, of a commit that descends from this one, either succeeded as a whole
// or has a job or step with one of the names that succeeded. Moving anything
// then would take it back to an older build.
//
// A newer run that did not publish the thing does not count: the older one is
// still the newest build of it there is. Anything that cannot be read throws, so
// the job fails without moving a tag.

import * as process from "node:process";

const WORKFLOW = "dashboard-publish.yml";

/** `key=a,b` arguments as [key, [names]]. */
export function parseArgs(args) {
    return args.map((arg) => {
        const at = arg.indexOf("=");
        if (at < 1 || at === arg.length - 1) throw new Error(`expected <key>=<name>[,<name>], got ${arg}`);
        return [arg.slice(0, at), arg.slice(at + 1).split(",")];
    });
}

/** The names of a run's jobs, and of its steps, that succeeded. */
export function succeeded(jobs) {
    const names = new Set();
    for (const job of jobs) {
        if (job.conclusion === "success") names.add(job.name);
        for (const step of job.steps ?? []) if (step.conclusion === "success") names.add(step.name);
    }
    return names;
}

/**
 * Which keys a newer run has published. `api` takes a path under the repository
 * and answers its JSON.
 */
export async function superseded(wanted, { api, sha, runId }) {
    const result = Object.fromEntries(wanted.map(([key]) => [key, false]));
    const { workflow_runs: runs } = await api(`actions/workflows/${WORKFLOW}/runs?branch=main&per_page=50`);
    for (const run of runs) {
        // Run ids only grow, so an earlier run cannot hold a newer commit's push.
        if (run.id <= Number(runId) || run.head_sha === sha) continue;
        if (run.event === "workflow_dispatch" && (run.display_title ?? "").startsWith("Dry run")) continue;
        const { status } = await api(`compare/${sha}...${run.head_sha}`);
        if (status !== "ahead") continue;
        if (run.conclusion === "success") return Object.fromEntries(wanted.map(([key]) => [key, true]));
        const names = succeeded((await api(`actions/runs/${run.id}/jobs?per_page=100`)).jobs);
        for (const [key, any] of wanted) if (any.some((name) => names.has(name))) result[key] = true;
    }
    return result;
}

async function main() {
    const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: runId, GH_TOKEN: token } = process.env;
    if (!repository || !sha || !runId || !token) throw new Error("GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_RUN_ID and GH_TOKEN are required");
    const api = async (path) => {
        const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
            headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" }
        });
        if (!response.ok) throw new Error(`${path} answered ${response.status}`);
        return response.json();
    };
    const result = await superseded(parseArgs(process.argv.slice(2)), { api, sha, runId });
    for (const [key, value] of Object.entries(result)) {
        if (value) process.stderr.write(`::notice title=Superseded::${key}: a newer run has published it; left alone.\n`);
        process.stdout.write(`${key}=${value}\n`);
    }
}

if (process.argv[1]?.endsWith("publish-superseded.mjs")) await main();
