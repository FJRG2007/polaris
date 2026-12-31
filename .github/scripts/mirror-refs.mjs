#!/usr/bin/env node
/**
 * Copy every branch and tag of this repository to its mirror (docs/mirrors.md).
 *
 *   MIRROR_SOURCE_URL=... MIRROR_URL=... [MIRROR_TOKEN=...] node .github/scripts/mirror-refs.mjs
 *
 * GitHub is the source of truth and the mirror follows it, with two exceptions
 * that exist because the mirror is what is left when GitHub is not:
 * - `main` only moves forward. If GitHub's `main` no longer contains the
 *   mirror's, history was lost or rewritten there, and the mirror keeps its own.
 * - a run never deletes a large share of the mirror's refs. A repository that
 *   was emptied must not empty its copy.
 * Either one stops the run with nothing changed. MIRROR_ALLOW_MASS_DELETE=true
 * lifts the second, for a clean-up that was meant; nothing lifts the first.
 *
 * Pushes `refs/heads/*` and `refs/tags/*` by name rather than with `--mirror`,
 * which would also carry GitHub's own `refs/pull/*`.
 */

import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const MAIN = "refs/heads/main";
const BATCH = 100;
/** Deletions always allowed in one run; above it, at most a quarter of the refs. */
const FREE_DELETIONS = 60;

/** `git ls-remote` output as a map of ref name to object id. */
export function parseRefs(output) {
    const refs = new Map();
    for (const line of output.split("\n")) {
        const [id, name] = line.trim().split(/\s+/);
        if (/^refs\/(heads|tags)\//.test(name ?? "") && !name.endsWith("^{}")) refs.set(name, id);
    }
    return refs;
}

/** What has to change on the mirror for it to hold what the source holds. */
export function planRefs(source, mirror) {
    const push = [...source].filter(([name, id]) => mirror.get(name) !== id).map(([name]) => name);
    // `main` first: the first branch a new project receives becomes its default.
    push.sort((a, b) => Number(b === MAIN) - Number(a === MAIN) || (a < b ? -1 : 1));
    return { push, remove: [...mirror.keys()].filter((name) => !source.has(name)).sort() };
}

/** Why a plan must not be applied, or null when it may be. */
export function refusal(source, mirror, plan, allowMassDelete = false) {
    if (!source.has(MAIN)) return "the source has no main branch";
    const most = Math.max(FREE_DELETIONS, Math.floor(mirror.size / 4));
    if (!allowMassDelete && plan.remove.length > most)
        return `${plan.remove.length} of the mirror's ${mirror.size} refs are gone from the source (at most ${most} are deleted in one run)`;
    return null;
}

/** Git's configuration for an HTTPS token, kept out of argv and of the URL. */
export function authEnv(url, token) {
    if (!token) return {};
    const basic = Buffer.from(`oauth2:${token}`).toString("base64");
    return {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `http.${new URL(url).origin}/.extraHeader`,
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
    };
}

/** Bring the mirror up to the source. Returns the plan that was applied. */
export function mirrorRefs({ sourceUrl, mirrorUrl, token, allowMassDelete = false, log = console.log }) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...authEnv(mirrorUrl, token) };
    const git = (args, options = {}) =>
        execFileSync("git", args, {
            env,
            encoding: "utf8",
            maxBuffer: 256 * 1024 * 1024,
            stdio: ["ignore", "pipe", "inherit"],
            ...options
        });
    const remote = (url) => parseRefs(git(["ls-remote", "--heads", "--tags", url]));

    const mirror = remote(mirrorUrl);
    const listed = remote(sourceUrl);
    const early = planRefs(listed, mirror);
    const refused = refusal(listed, mirror, early, allowMassDelete);
    if (refused) throw new Error(`mirror left as it is: ${refused}`);
    if (early.push.length === 0 && early.remove.length === 0) {
        log(`up to date: ${mirror.size} refs`);
        return early;
    }

    const dir = mkdtempSync(join(tmpdir(), "polaris-mirror-"));
    try {
        git(["init", "--quiet", "--bare", dir]);
        const local = (args, options) => git(["-C", dir, ...args], options);
        local(["fetch", "--quiet", "--no-tags", sourceUrl, "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]);

        // Planned again from what was fetched: a ref can move after it was listed.
        const source = parseRefs(local(["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/tags"]));
        const plan = planRefs(source, mirror);
        const late = refusal(source, mirror, plan, allowMassDelete);
        if (late) throw new Error(`mirror left as it is: ${late}`);

        const kept = mirror.get(MAIN);
        if (kept && kept !== source.get(MAIN)) {
            try {
                local(["merge-base", "--is-ancestor", kept, MAIN], { stdio: "ignore" });
            } catch {
                throw new Error(`mirror left as it is: the source's main does not contain the mirror's (${kept})`);
            }
        }

        // `main` without the `+`, so the server refuses a rewind as well.
        const specs = [
            ...plan.push.map((name) => `${name === MAIN ? "" : "+"}${name}:${name}`),
            ...plan.remove.map((name) => `:${name}`)
        ];
        const batches = plan.push[0] === MAIN ? [specs.splice(0, 1)] : [];
        while (specs.length > 0) batches.push(specs.splice(0, BATCH));
        for (const batch of batches) {
            try {
                local(["push", "--quiet", mirrorUrl, ...batch]);
            } catch {
                // One refused ref fails the command and not the others; what the
                // mirror really holds is read back below.
                log(`::warning::a push of ${batch.length} refs was not fully accepted`);
            }
        }

        const left = planRefs(source, remote(mirrorUrl));
        const missing = [...left.push, ...left.remove];
        if (missing.length > 0)
            throw new Error(`the mirror did not take ${missing.length} refs: ${missing.slice(0, 10).join(", ")}`);
        log(`mirrored ${plan.push.length} refs, deleted ${plan.remove.length}; ${source.size} in total`);
        return plan;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { MIRROR_SOURCE_URL, MIRROR_URL, MIRROR_TOKEN, MIRROR_ALLOW_MASS_DELETE } = process.env;
    try {
        if (!MIRROR_SOURCE_URL || !MIRROR_URL) throw new Error("MIRROR_SOURCE_URL and MIRROR_URL are required");
        mirrorRefs({
            sourceUrl: MIRROR_SOURCE_URL,
            mirrorUrl: MIRROR_URL,
            token: MIRROR_TOKEN,
            allowMassDelete: MIRROR_ALLOW_MASS_DELETE === "true"
        });
    } catch (error) {
        console.error(`::error::${error.message}`);
        process.exitCode = 1;
    }
}
