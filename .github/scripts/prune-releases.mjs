#!/usr/bin/env node
/**
 * Delete the GitHub releases of one product that nothing reads any more, with
 * their tags (docs/release-retention.md).
 *
 *   node .github/scripts/prune-releases.mjs --product desktop [--product cli ...] [--dry-run]
 *   node .github/scripts/prune-releases.mjs --all --dry-run
 *
 * Options:
 *   --product <name>       A product from PRODUCTS; repeatable.
 *   --all                  Every product in PRODUCTS.
 *   --dry-run              List what would be deleted and change nothing.
 *   --grace-minutes <n>    Keep a release superseded less than this long ago (default 60).
 *   --limit <n>            Delete at most this many releases in one run (default 100).
 *   --json <file>          Also write the plan as JSON to this file.
 *
 * Reads GITHUB_REPOSITORY ("owner/name") and GH_TOKEN or GITHUB_TOKEN from the
 * environment. A dry run needs no write access; a real one needs
 * `contents: write`.
 *
 * What is kept, per product (`selectPrunable`, pure and tested):
 * - the newest published release, by version;
 * - for every file a download screen offers (`slots`), the newest release that
 *   carries it, because the Downloads page reaches back for a platform the newest
 *   release lacks (`pickFileAcross` in dashboard/packages/ui/src/downloads/account/app-releases.ts);
 * - anything superseded less than `--grace-minutes` ago, so a screen that cached
 *   the list a moment ago does not offer a file that has just gone;
 * - every draft and prerelease, and the repository's "Latest" release.
 * Releases whose tag is not a product prefix followed by a version
 * (`app-catalog`, `device-plugins`, `terminal-assets-v1`, ...) are never looked at.
 */

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Every product released from this repository, by tag prefix. `slots` are the
 * file matches a Downloads row asks for (`has` every term, `not` none, lowercase
 * substring, as `pickFile` matches). `keepTags` leaves the git tag in place
 * when the release goes.
 */
export const PRODUCTS = {
    desktop: {
        prefix: "desktop-v",
        // DESKTOP_ROWS in app-download-offers.tsx. The macOS builds are optional
        // (desktop.yml, BUG-0162), so a release often lacks one of them.
        slots: [
            { name: "windows-exe", has: [".exe"] },
            { name: "macos-arm64-dmg", has: [".dmg", "arm64"] },
            { name: "macos-x64-dmg", has: [".dmg", "x64"] },
            { name: "linux-deb", has: [".deb"] },
            { name: "linux-appimage", has: [".appimage"] }
        ]
    },
    extension: {
        prefix: "extension-v",
        // EXTENSION_ROWS in app-download-offers.tsx.
        slots: [
            { name: "chrome-zip", has: [".zip", "chrome"], not: ["sources"] },
            { name: "firefox-zip", has: [".zip", "firefox"], not: ["sources"] }
        ]
    },
    terminal: {
        prefix: "terminal-v",
        // TERMINAL_ROWS in app-download-offers.tsx.
        slots: [
            { name: "windows-exe", has: [".exe"] },
            { name: "macos-dmg", has: [".dmg"] },
            { name: "linux-appimage", has: [".appimage"] }
        ]
    },
    android: {
        prefix: "android-v",
        slots: [{ name: "apk", has: [".apk"] }],
        // F-Droid builds from tags: its recipe names a tag per build
        // (mobile/android/fdroid/app.polaris.mobile.yml) and watches them for new
        // versions, so the tags stay even when the releases go.
        keepTags: true
    },
    cli: { prefix: "cli-v", slots: [] },
    companion: { prefix: "companion-v", slots: [] },
    streamdeck: { prefix: "streamdeck-v", slots: [] },
    tv: { prefix: "tv-v", slots: [] },
    dashboard: { prefix: "dashboard-v", slots: [] },
    "unifi-unas": { prefix: "unifi-unas-v", slots: [] }
};

/** Releases that are not versions of anything and are never deleted, whatever
 *  a prefix would say. */
export const PROTECTED_TAGS = new Set(["terminal-assets-v1", "app-catalog", "device-addons", "device-plugins"]);

/** The numbers of a version, in order: `0.1.163` -> [0, 1, 163], and the
 *  terminal's `0.2026.12.02.19.10.oss_00` -> [0, 2026, 12, 2, 19, 10, 0].
 *  Null when the text does not start with a digit. */
export function parseVersion(text) {
    if (!/^\d/.test(text)) return null;
    return text.split(/\D+/).filter((part) => part !== "").map(Number);
}

/** -1, 0 or 1, segment by segment as numbers, a missing segment counting as zero. */
export function compareVersions(a, b) {
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) return Math.sign(difference);
    }
    return 0;
}

/** Whether a release carries a file matching the slot, as `pickFile` matches. */
export function carries(release, slot) {
    const has = slot.has.map((term) => term.toLowerCase());
    const not = (slot.not ?? []).map((term) => term.toLowerCase());
    return (release.assets ?? []).some((asset) => {
        const name = String(asset?.name ?? "").toLowerCase();
        return name !== "" && has.every((term) => name.includes(term)) && !not.some((term) => name.includes(term));
    });
}

function moment(text) {
    const value = typeof text === "string" ? Date.parse(text) : Number.NaN;
    return Number.isFinite(value) ? value : null;
}

/**
 * Which releases of one product to keep and which to delete.
 *
 * `releases` are GitHub's release objects (`tag_name`, `draft`, `prerelease`,
 * `published_at`, `assets[].name`); `latestTag` is the repository's "Latest"
 * release, or null. Returns `{ keep, prune, ignored }`: `keep` and `prune` hold
 * `{ release, tag, version, reasons }` newest first, `ignored` the product's
 * drafts, prereleases and tags with no version, which are left alone.
 *
 * A release has roles: being the newest, and being the newest carrier of each
 * slot it matches. A role is superseded when a newer release takes it, at the
 * earliest publication among the newer releases that can. A release is deleted
 * only once every role it has is superseded, and the last of them at least
 * `graceMs` before `now`.
 */
export function selectPrunable(releases, product, { now, graceMs, latestTag = null }) {
    const ignored = [];
    const published = [];
    for (const release of releases) {
        const tag = release?.tag_name;
        if (typeof tag !== "string" || !tag.startsWith(product.prefix) || PROTECTED_TAGS.has(tag)) continue;
        const version = parseVersion(tag.slice(product.prefix.length));
        const at = moment(release.published_at);
        if (!version || release.draft === true || release.prerelease === true || at === null) {
            ignored.push({ release, tag, reasons: [release.draft ? "draft" : release.prerelease ? "prerelease" : "no version"] });
            continue;
        }
        published.push({ release, tag, version, at });
    }
    published.sort((a, b) => compareVersions(b.version, a.version) || b.at - a.at);

    const keep = [];
    const prune = [];
    published.forEach((entry, index) => {
        const newer = published.slice(0, index);
        const roles = [{ name: "newest", newer }];
        for (const slot of product.slots ?? []) {
            if (carries(entry.release, slot)) roles.push({ name: `newest ${slot.name}`, newer: newer.filter((other) => carries(other.release, slot)) });
        }
        const reasons = [];
        let superseded = 0;
        for (const role of roles) {
            if (role.newer.length === 0) reasons.push(role.name);
            else superseded = Math.max(superseded, Math.min(...role.newer.map((other) => other.at)));
        }
        if (reasons.length === 0 && now - superseded < graceMs) reasons.push(`superseded ${Math.floor((now - superseded) / 60_000)} min ago`);
        if (entry.tag === latestTag) reasons.push("repository's Latest release");
        const decided = { release: entry.release, tag: entry.tag, version: entry.version.join("."), reasons };
        (reasons.length > 0 ? keep : prune).push(decided);
    });
    return { keep, prune, ignored };
}

const API = "https://api.github.com";

async function request(method, path, token) {
    const headers = { accept: "application/vnd.github+json", "user-agent": "polaris-release-prune", "x-github-api-version": "2022-11-28" };
    if (token) headers.authorization = `Bearer ${token}`;
    return fetch(`${API}${path}`, { method, headers, signal: AbortSignal.timeout(30_000) });
}

async function listReleases(repo, token) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
        const response = await request("GET", `/repos/${repo}/releases?per_page=100&page=${page}`, token);
        if (!response.ok) throw new Error(`Listing releases answered HTTP ${response.status}.`);
        const body = await response.json();
        if (!Array.isArray(body)) throw new Error("Listing releases did not answer with a list.");
        all.push(...body);
        if (body.length < 100) return all;
    }
    throw new Error("More than 5000 releases; refusing to act on a partial list.");
}

async function latestTag(repo, token) {
    const response = await request("GET", `/repos/${repo}/releases/latest`, token);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Reading the Latest release answered HTTP ${response.status}.`);
    return (await response.json()).tag_name ?? null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** GitHub's secondary limit is about 80 writes a minute; one a second stays under it. */
const WRITE_SPACING_MS = 1000;

function parseArgs(argv) {
    const options = { products: [], dryRun: false, graceMinutes: 60, limit: 100, json: null };
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index];
        const value = () => {
            const next = argv[++index];
            if (next === undefined) throw new Error(`${argument} needs a value.`);
            return next;
        };
        if (argument === "--product") options.products.push(value());
        else if (argument === "--all") options.products.push(...Object.keys(PRODUCTS));
        else if (argument === "--dry-run") options.dryRun = true;
        else if (argument === "--grace-minutes") options.graceMinutes = Number(value());
        else if (argument === "--limit") options.limit = Number(value());
        else if (argument === "--json") options.json = value();
        else throw new Error(`Unknown argument ${argument}.`);
    }
    for (const product of options.products) if (!Object.hasOwn(PRODUCTS, product)) throw new Error(`Unknown product ${product}.`);
    if (options.products.length === 0) throw new Error("Name a --product or --all.");
    if (!Number.isFinite(options.graceMinutes) || options.graceMinutes < 0) throw new Error("--grace-minutes must be a number of minutes.");
    if (!Number.isInteger(options.limit) || options.limit < 0) throw new Error("--limit must be a whole number.");
    options.products = [...new Set(options.products)];
    return options;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const repo = process.env.GITHUB_REPOSITORY ?? "";
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("GITHUB_REPOSITORY must be owner/name.");
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    if (!options.dryRun && !token) throw new Error("A token is needed to delete releases.");

    const releases = await listReleases(repo, token);
    const latest = await latestTag(repo, token);
    const now = Date.now();
    console.log(`${repo}: ${releases.length} releases, Latest is ${latest ?? "none"}, grace ${options.graceMinutes} min${options.dryRun ? ", dry run" : ""}.`);

    const plan = {};
    let budget = options.limit;
    let stopped = false;
    for (const name of options.products) {
        const product = PRODUCTS[name];
        const { keep, prune, ignored } = selectPrunable(releases, product, { now, graceMs: options.graceMinutes * 60_000, latestTag: latest });
        plan[name] = {
            keep: keep.map((entry) => ({ tag: entry.tag, reasons: entry.reasons })),
            prune: prune.map((entry) => ({ tag: entry.tag, published_at: entry.release.published_at, deleteTag: !product.keepTags })),
            ignored: ignored.map((entry) => ({ tag: entry.tag, reasons: entry.reasons }))
        };
        console.log(`\n${name}: keep ${keep.length}, delete ${prune.length}${product.keepTags ? " (releases only, tags stay)" : " (with tags)"}, ignored ${ignored.length}`);
        for (const entry of keep) console.log(`  keep    ${entry.tag} (${entry.reasons.join("; ")})`);
        for (const entry of ignored) console.log(`  ignore  ${entry.tag} (${entry.reasons.join("; ")})`);
        // Oldest first, so a run cut short by the limit leaves the newer ones.
        for (const entry of [...prune].reverse()) {
            if (options.dryRun) {
                console.log(`  delete  ${entry.tag} (dry run)`);
                continue;
            }
            if (stopped || budget <= 0) {
                console.log(`  later   ${entry.tag} (over this run's limit)`);
                continue;
            }
            const deleted = await request("DELETE", `/repos/${repo}/releases/${entry.release.id}`, token);
            await sleep(WRITE_SPACING_MS);
            if (deleted.status === 403 || deleted.status === 429) {
                console.log(`::warning::GitHub refused ${entry.tag} with HTTP ${deleted.status} (rate limit); the rest waits for the next run.`);
                stopped = true;
                continue;
            }
            if (!deleted.ok && deleted.status !== 404) {
                console.log(`::warning::Deleting the release ${entry.tag} answered HTTP ${deleted.status}; left in place.`);
                continue;
            }
            budget--;
            let tagNote = "tag kept";
            if (!product.keepTags) {
                const ref = await request("DELETE", `/repos/${repo}/git/refs/tags/${encodeURIComponent(entry.tag)}`, token);
                await sleep(WRITE_SPACING_MS);
                tagNote = ref.ok || ref.status === 422 || ref.status === 404 ? "tag deleted" : `tag left (HTTP ${ref.status})`;
            }
            console.log(`  deleted ${entry.tag} (release, ${tagNote})`);
        }
    }
    if (options.json) writeFileSync(options.json, `${JSON.stringify({ repo, now: new Date(now).toISOString(), latest, plan }, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
