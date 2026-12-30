#!/usr/bin/env node
// Deletes the Actions caches nothing will restore again, so the ones main's
// builds read are not evicted to make room.
//
//   node .github/scripts/prune-caches.mjs [--dry-run]
//
// Deleted: a cache of a branch or tag that no longer exists, of a pull request
// that is closed, and every terminal Rust cache but the newest of its key prefix
// on its ref. Everything else is kept.

import * as process from "node:process";
import * as child from "node:child_process";

/** The terminal's rust-cache keys end in two hashes; what is before names the job. */
const SUPERSEDED = /^(v0-rust-terminal-.+?)-[0-9a-f]{8}-[0-9a-f]{8}$/;

/**
 * The caches to delete. `branches` and `tags` are full refs that exist;
 * `openPulls` the numbers of the open pull requests.
 */
export function stale(caches, { branches, tags, openPulls }) {
    const newest = new Set();
    const seen = new Set();
    for (const cache of [...caches].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
        const family = SUPERSEDED.exec(cache.key)?.[1];
        if (!family) continue;
        const id = `${cache.ref} ${family}`;
        if (!seen.has(id)) newest.add(cache.id);
        seen.add(id);
    }
    return caches.filter((cache) => {
        const pull = /^refs\/pull\/(\d+)\//.exec(cache.ref)?.[1];
        if (pull) {
            if (!openPulls.has(Number(pull))) return true;
        } else if (cache.ref.startsWith("refs/heads/")) {
            if (!branches.has(cache.ref)) return true;
        } else if (cache.ref.startsWith("refs/tags/")) {
            if (!tags.has(cache.ref)) return true;
        }
        return SUPERSEDED.test(cache.key) && !newest.has(cache.id);
    });
}

function gh(args) {
    return child.execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const lines = (args) => gh(args).split("\n").filter(Boolean);

function main() {
    const repository = process.env.GITHUB_REPOSITORY;
    if (!repository) throw new Error("GITHUB_REPOSITORY is required");
    const dryRun = process.argv.includes("--dry-run");
    // Caches first: a branch pushed while this runs is then in the lists below.
    const caches = JSON.parse(gh(["cache", "list", "--repo", repository, "--limit", "1000", "--json", "id,key,ref,createdAt,sizeInBytes"]));
    const refs = (kind) => new Set(lines(["api", "--paginate", `repos/${repository}/git/matching-refs/${kind}/`, "--jq", ".[].ref"]));
    const branches = refs("heads");
    // Main missing from the list means the list is wrong, not that main is gone.
    if (!branches.has("refs/heads/main")) throw new Error("the branch list does not hold main; deleting nothing");
    const openPulls = new Set(lines(["api", "--paginate", `repos/${repository}/pulls?state=open&per_page=100`, "--jq", ".[].number"]).map(Number));
    const doomed = stale(caches, { branches, tags: refs("tags"), openPulls });
    let freed = 0;
    for (const cache of doomed) {
        process.stdout.write(`${dryRun ? "would delete" : "delete"} ${cache.ref} ${cache.key}\n`);
        freed += cache.sizeInBytes;
        if (dryRun) continue;
        try {
            gh(["cache", "delete", String(cache.id), "--repo", repository]);
        } catch {
            process.stdout.write(`::warning::could not delete cache ${cache.id}\n`);
        }
    }
    process.stdout.write(`${doomed.length} of ${caches.length} cache(s), ${Math.round(freed / 1e6)} MB\n`);
}

if (process.argv[1]?.endsWith("prune-caches.mjs")) main();
