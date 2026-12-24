#!/usr/bin/env node
// Has this exact tree already passed a scope of Dashboard CI, and which commit
// before it did?
//
//   node .github/scripts/ci-tree-pass.mjs find <scope>... [--base-scope <scope>] [--from <rev>]
//
// A run that passes a scope uploads an artifact named `ci-pass-<scope>-<tree>`,
// where <tree> is `git rev-parse HEAD^{tree}`: the content that was tested, not
// the commit. A squash merge of a pull request that was up to date with main
// lands on main as a new commit with the very tree the pull request's run tested
// (refs/pull/N/merge), so the publish's suite calls find that record and report
// success instead of running the same tests on the same files again. It is the
// same-content detection of fkirc/skip-duplicate-actions, keyed by tree so a new
// commit with old content still matches.
//
// Prints, as GitHub output lines:
//   <scope>_run=<run id>   the run that passed this tree for <scope> (empty: none)
//   base=<sha>             the nearest first-parent ancestor of --from (default
//                          HEAD^1, the pull request's base in a merge ref, or the
//                          previous commit on main) whose tree passed --base-scope:
//                          what a selection of affected tests can be measured
//                          from without leaving a commit in between untested.
//                          Empty when none of the last few dozen did.
//
// Only a record from a run of this repository counts, never one a fork's pull
// request uploaded: a fork can upload any artifact it likes. Anything it cannot
// read - no token, the API refusing - answers "no record", which runs the work.

import * as process from "node:process";
import * as child from "node:child_process";

const DEPTH = 40;

function git(args) {
    return child.execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** The artifact name a pass of `scope` on `tree` is recorded under. */
export function recordName(scope, tree) {
    return `ci-pass-${scope}-${tree}`;
}

/**
 * The id of a run that recorded `name`, or null. A record counts only when it
 * has not expired and was uploaded by a run of this repository's own code.
 */
export async function findRecord(name, { repository, repositoryId, token, fetchImpl = fetch }) {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=20`, {
        headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" }
    });
    if (!response.ok) throw new Error(`the artifacts API answered ${response.status}`);
    const { artifacts = [] } = await response.json();
    const own = artifacts.find((artifact) => artifact.name === name && !artifact.expired && String(artifact.workflow_run?.head_repository_id) === String(repositoryId)
        && String(artifact.workflow_run?.repository_id) === String(repositoryId));
    return own ? String(own.workflow_run.id) : null;
}

async function main() {
    const args = process.argv.slice(2);
    if (args[0] !== "find") {
        process.stderr.write("usage: ci-tree-pass.mjs find <scope>... [--base-scope <scope>] [--from <rev>]\n");
        process.exit(2);
    }
    const scopes = [];
    let baseScope = null;
    let from = null;
    for (let at = 1; at < args.length; at++) {
        if (args[at] === "--base-scope") baseScope = args[++at];
        else if (args[at] === "--from") from = args[++at];
        else scopes.push(args[at]);
    }
    const options = {
        repository: process.env.GITHUB_REPOSITORY,
        repositoryId: process.env.GITHUB_REPOSITORY_ID,
        token: process.env.GITHUB_TOKEN
    };
    const lines = [];
    const tree = git(["rev-parse", "HEAD^{tree}"]);
    lines.push(`tree=${tree}`);
    const lookup = async (name) => {
        if (!options.repository || !options.repositoryId || !options.token) return null;
        try {
            return await findRecord(name, options);
        } catch (error) {
            process.stderr.write(`::warning title=Tree records::${name}: ${error.message}; running instead.\n`);
            return null;
        }
    };
    for (const scope of scopes) lines.push(`${scope}_run=${(await lookup(recordName(scope, tree))) ?? ""}`);
    if (baseScope) {
        let base = "";
        let commits = [];
        try {
            const start = from ?? (git(["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ").length > 1 ? "HEAD^1" : "");
            if (start) commits = git(["rev-list", "--first-parent", `--max-count=${DEPTH}`, start]).split("\n").filter(Boolean);
        } catch {}
        // Eight at a time, nearest first: the base is usually the first or second.
        for (let at = 0; at < commits.length && !base; at += 8) {
            const batch = commits.slice(at, at + 8);
            const found = await Promise.all(batch.map(async (commit) => (await lookup(recordName(baseScope, git(["rev-parse", `${commit}^{tree}`])))) ? commit : null));
            base = found.find(Boolean) ?? "";
        }
        lines.push(`base=${base}`);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("ci-tree-pass.mjs")) await main();
