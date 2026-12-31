#!/usr/bin/env node
/**
 * Keep a copy of what this repository holds outside git: issues, pull requests,
 * their comments, labels and milestones (docs/mirrors.md).
 *
 *   GITHUB_REPOSITORY=... GH_TOKEN=... MIRROR_PROJECT=... MIRROR_TOKEN=... node .github/scripts/mirror-tracker.mjs
 *
 * One gzipped file of JSON lines per list, exactly as GitHub's API answers them,
 * in the mirror's `tracker/<date>` package. `counts.json` goes last and marks the
 * export as whole: a day that has one is not exported again, and a day without one
 * is tried again by the next run. The last seven whole exports are kept. An export
 * that comes back much smaller than the last whole one replaces nothing.
 */

import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { gitlabFromEnv, request } from "./mirror-gitlab.mjs";

export const PACKAGE = "tracker";
const KEEP = 7;
const LISTS = {
    // GitHub lists every pull request as an issue too; `pulls` adds the rest.
    issues: "issues?state=all&sort=created&direction=asc",
    "issue-comments": "issues/comments?sort=created&direction=asc",
    pulls: "pulls?state=all&sort=created&direction=asc",
    "review-comments": "pulls/comments?sort=created&direction=asc",
    labels: "labels?",
    milestones: "milestones?state=all"
};

/** The address of the next page, from a `Link` header. */
export function nextPage(link) {
    return /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1] ?? null;
}

async function readAll(url, token) {
    const items = [];
    for (let next = url; next; ) {
        const response = await request(next, async () => ({
            headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) }
        }));
        items.push(...(await response.json()));
        next = nextPage(response.headers.get("link"));
    }
    return items;
}

export async function mirrorTracker({ gitlab, repo, token, api = "https://api.github.com", today = new Date(), log = console.log }) {
    const version = today.toISOString().slice(0, 10);
    const stored = (await gitlab.packages(PACKAGE)).sort((a, b) => (a.version < b.version ? 1 : -1));
    const whole = [];
    for (const entry of stored) {
        const text = await gitlab.text(PACKAGE, entry.version, "counts.json");
        if (text !== null) whole.push({ ...entry, counts: JSON.parse(text) });
    }
    const done = whole.find((entry) => entry.version === version);
    if (done) {
        log(`tracker ${version}: already exported`);
        return done.counts;
    }

    const lists = {};
    for (const [name, path] of Object.entries(LISTS))
        lists[name] = await readAll(`${api}/repos/${repo}/${path}${path.endsWith("?") ? "" : "&"}per_page=100`, token);
    const counts = Object.fromEntries(Object.entries(lists).map(([name, items]) => [name, items.length]));

    const before = whole[0]?.counts ?? {};
    for (const name of ["issues", "pulls"])
        if (counts[name] < (before[name] ?? 0) / 2)
            throw new Error(`GitHub lists ${counts[name]} ${name}, down from ${before[name]}; the last copies are kept`);

    const dir = mkdtempSync(join(tmpdir(), "polaris-tracker-"));
    try {
        for (const [name, items] of Object.entries(lists)) {
            const path = join(dir, name);
            writeFileSync(path, gzipSync(items.map((item) => `${JSON.stringify(item)}\n`).join("")));
            await gitlab.uploadFile(PACKAGE, version, `${name}.jsonl.gz`, path);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
    await gitlab.uploadText(PACKAGE, version, "counts.json", JSON.stringify(counts));
    const files = new Set([...Object.keys(lists).map((name) => `${name}.jsonl.gz`), "counts.json"]);
    const kept = new Set(whole.slice(0, KEEP - 1).map((entry) => entry.id));
    for (const entry of stored) {
        if (entry.version === version) await gitlab.tidyPackage(entry.id, files);
        else if (!kept.has(entry.id)) await gitlab.deletePackage(entry.id);
    }
    log(`tracker ${version}: ${JSON.stringify(counts)}`);
    return counts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await mirrorTracker({ gitlab: gitlabFromEnv(), repo: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN });
    } catch (error) {
        console.error(`::error::${error.message}`);
        process.exitCode = 1;
    }
}
