#!/usr/bin/env node
/**
 * Copy this repository's releases, notes and files, to its mirror (docs/mirrors.md).
 *
 *   GITHUB_REPOSITORY=... GH_TOKEN=... MIRROR_PROJECT=... MIRROR_TOKEN=... node .github/scripts/mirror-releases.mjs
 *
 * Each release's files are stored as one generic package, `releases/<tag>`, and
 * a GitLab release links them. `release.json` is written last and says what the
 * package holds, so a run that was cut short is picked up where it stopped and a
 * file that has not changed is never sent twice.
 *
 * A release deleted on GitHub (prune-releases.yml does, all day) goes here too,
 * unless most of them went at once: that is not a clean-up.
 */

import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { gitlabFromEnv, packageFileName, request } from "./mirror-gitlab.mjs";

export const PACKAGE = "releases";
const MARKER = "release.json";
/** Releases always deletable in one run; above it, at most half of the mirror's. */
const FREE_DELETIONS = 10;

/** What identifies an asset's bytes: its digest, or when it was last replaced. */
const assetKey = (asset) => asset.digest || `${asset.size}:${asset.updated_at}`;

/** What the mirror should hold for a release. */
export function describe(release) {
    return {
        tag: release.tag_name,
        name: release.name || release.tag_name,
        notes: release.body ?? "",
        prerelease: Boolean(release.prerelease),
        published: release.published_at ?? release.created_at,
        assets: Object.fromEntries(release.assets.map((asset) => [packageFileName(asset.name), assetKey(asset)]))
    };
}

/** Which mirrored releases to delete, or an error when it looks like a loss. */
export function planDeletions(tags, mirrored) {
    if (tags.size === 0) throw new Error("GitHub lists no releases; the mirror keeps its own");
    const gone = mirrored.filter((tag) => !tags.has(tag));
    const most = Math.max(FREE_DELETIONS, Math.floor(mirrored.length / 2));
    if (gone.length > most)
        throw new Error(`${gone.length} of the mirror's ${mirrored.length} releases are gone from GitHub; nothing deleted`);
    return gone;
}

/** The notes with a link to every file, which is what a GitLab release shows. */
export function notes(wanted, fileUrl) {
    const files = Object.keys(wanted.assets).map((file) => `- [${file}](${fileUrl(file)})`);
    return [wanted.notes.trim(), files.length > 0 ? `### Files\n\n${files.join("\n")}` : ""].filter(Boolean).join("\n\n") || wanted.tag;
}

async function githubReleases(repo, token, api) {
    const releases = [];
    for (let page = 1; ; page++) {
        const response = await request(`${api}/repos/${repo}/releases?per_page=100&page=${page}`, async () => ({
            headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) }
        }));
        const part = await response.json();
        releases.push(...part.filter((release) => !release.draft));
        if (part.length < 100) return releases;
    }
}

/** Download an asset, and refuse bytes that are not the ones GitHub names. */
async function download(asset, path) {
    const response = await request(asset.browser_download_url);
    const hash = createHash("sha256");
    let size = 0;
    const tap = new Transform({
        transform(chunk, _encoding, done) {
            hash.update(chunk);
            size += chunk.length;
            done(null, chunk);
        }
    });
    await pipeline(Readable.fromWeb(response.body), tap, createWriteStream(path));
    const digest = `sha256:${hash.digest("hex")}`;
    if (size !== asset.size || (asset.digest?.startsWith("sha256:") && asset.digest !== digest))
        throw new Error(`${asset.name} did not arrive as GitHub lists it`);
}

async function mirrorRelease(gitlab, release, existing, log) {
    const wanted = describe(release);
    const text = JSON.stringify(wanted);
    const stored = await gitlab.text(PACKAGE, wanted.tag, MARKER);
    if (stored === text && existing) return false;

    let held = {};
    try {
        held = JSON.parse(stored ?? "{}").assets ?? {};
    } catch {
        // A marker that does not parse vouches for nothing: send every file.
    }
    const dir = mkdtempSync(join(tmpdir(), "polaris-release-"));
    try {
        for (const asset of release.assets) {
            const file = packageFileName(asset.name);
            if (held[file] === assetKey(asset)) continue;
            const path = join(dir, file);
            await download(asset, path);
            await gitlab.uploadFile(PACKAGE, wanted.tag, file, path);
            rmSync(path);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }

    const body = {
        name: wanted.name,
        description: notes(wanted, (file) => gitlab.fileUrl(PACKAGE, wanted.tag, file)),
        released_at: wanted.published
    };
    if (existing) await gitlab.json("PUT", `/releases/${encodeURIComponent(wanted.tag)}`, body);
    else if (!(await gitlab.json("POST", "/releases", { tag_name: wanted.tag, ...body })))
        throw new Error(`${wanted.tag}: the mirror did not take the release`);
    await gitlab.uploadText(PACKAGE, wanted.tag, MARKER, text);
    log(`mirrored ${wanted.tag} (${release.assets.length} files)`);
    return true;
}

export async function mirrorReleases({ gitlab, repo, token, api = "https://api.github.com", log = console.log }) {
    const releases = await githubReleases(repo, token, api);
    const mirrored = new Set((await gitlab.list("/releases")).map((release) => release.tag_name));
    const failures = [];
    const changed = [];
    for (const release of releases) {
        try {
            if (await mirrorRelease(gitlab, release, mirrored.has(release.tag_name), log)) changed.push(release.tag_name);
        } catch (error) {
            failures.push(`${release.tag_name}: ${error.message}`);
        }
    }

    const packages = await gitlab.packages(PACKAGE);
    for (const entry of packages.filter((item) => changed.includes(item.version))) {
        const release = releases.find((item) => item.tag_name === entry.version);
        await gitlab.tidyPackage(entry.id, new Set([MARKER, ...Object.keys(describe(release).assets)]));
    }

    const gone = planDeletions(
        new Set(releases.map((release) => release.tag_name)),
        [...new Set([...mirrored, ...packages.map((entry) => entry.version)])]
    );
    for (const tag of gone) {
        // GitLab drops a release together with its tag, which the refs step has
        // usually deleted by now, and answers 403 rather than 404 for one it no longer has.
        if (mirrored.has(tag)) await gitlab.json("DELETE", `/releases/${encodeURIComponent(tag)}`);
        for (const entry of packages.filter((item) => item.version === tag)) await gitlab.deletePackage(entry.id);
        log(`deleted ${tag}`);
    }
    if (failures.length > 0) throw new Error(`${failures.length} releases were not mirrored:\n${failures.join("\n")}`);
    log(`${releases.length} releases, ${changed.length} mirrored now, ${gone.length} deleted`);
    return { changed, gone };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await mirrorReleases({ gitlab: gitlabFromEnv(), repo: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN });
    } catch (error) {
        console.error(`::error::${error.message.replace(/\n/g, "%0A")}`);
        process.exitCode = 1;
    }
}
