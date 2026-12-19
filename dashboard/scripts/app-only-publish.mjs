#!/usr/bin/env node
/**
 * Whether a push to main changes only apps that ship as bundles, so the publish
 * workflow can publish those bundles alone and leave the dashboard image - and
 * every deployment's "Update Polaris" card - where it is (docs/addons-delivery.md).
 *
 *   node scripts/app-only-publish.mjs <base> <sha> <files.txt>
 *
 * <files.txt> holds the changed paths that would rebuild the dashboard image, one
 * per line (dashboard-publish.yml's `web` filter, tests already left out). Prints
 * one line of JSON: `{"apps":[{"id","dir"}]}` when every one of them belongs to an
 * app that can be delivered alone, or `{"all":"<why not>"}` when the image has to
 * be published. Anything it cannot read or does not recognise answers "all": a
 * skipped image publish is a change no deployment ever receives, a needless one
 * is only a few minutes of CI.
 *
 * An app is delivered alone only when an installed Polaris will actually take the
 * published build over the image's copy and keep it:
 *  - it opts into the published catalogue (`polaris.catalog`), and existed before
 *    this push under the same id;
 *  - it is not native (those always run the image's build) and keeps no tables in
 *    the core schema (`catalog.coreTables`: only the image carries their migrations);
 *  - its package.json changed in nothing but its version, and that version went
 *    up - a published build is kept over the image's only while it is newer, and
 *    a new host API, dependency or catalogue field is the image's to bring. The
 *    sections and texts a split manifest keeps under `manifest/` count as that
 *    manifest (app-package.mjs reads them from nowhere else).
 * The version bump itself touches three files outside the app (the lockfile's
 * workspace entry, the dashboard's pin and the generated shell metadata); those
 * are accepted when they differ in exactly those fields and nothing else.
 */

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const LOCKFILE = "dashboard/package-lock.json";
export const WEB_PACKAGE = "dashboard/apps/web/package.json";
export const BUNDLED = "dashboard/apps/web/src/lib/apps/bundled-apps.generated.json";
export const NATIVE_SOURCE = "dashboard/apps/web/src/lib/apps/native-apps.ts";

const APP_FILE = /^dashboard\/apps\/([^/]+)\/(.+)$/;
const APP_ID = /^[a-z][a-z0-9-]{0,63}$/;
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;
/** Packages under dashboard/apps that are not app bundles at all. */
const NOT_BUNDLES = new Set(["web", "extension", "site", "companion", "streamdeck"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Every path at which two JSON values differ, each as an array of keys. A key
 * present on one side only, or a value of another type, is reported at that key;
 * arrays of different lengths are reported whole.
 */
export function diffPaths(before, after, at = []) {
    if (isObject(before) && isObject(after)) {
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        return [...keys].flatMap((key) =>
            Object.hasOwn(before, key) && Object.hasOwn(after, key)
                ? diffPaths(before[key], after[key], [...at, key])
                : [[...at, key]]
        );
    }
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
        return before.flatMap((item, index) => diffPaths(item, after[index], [...at, index]));
    }
    return Object.is(before, after) ? [] : [at];
}

/** -1, 0 or 1 for two MAJOR.MINOR.PATCH versions, or null when either is not one. */
export function compareVersions(left, right) {
    const a = VERSION.exec(left ?? "");
    const b = VERSION.exec(right ?? "");
    if (!a || !b) return null;
    for (let part = 1; part <= 3; part++) {
        const difference = Number(a[part]) - Number(b[part]);
        if (difference !== 0) return Math.sign(difference);
    }
    return 0;
}

/** The ids in `NATIVE_APPS` (native-apps.ts), read from its source. */
export function nativeAppIds(source) {
    const block = /NATIVE_APPS\b[^=]*=\s*\{([^}]*)\}/.exec(source ?? "");
    if (!block) throw new Error("NATIVE_APPS was not found");
    return [...block[1].matchAll(/["']([a-z0-9-]+)["']\s*:/g)].map((match) => match[1]);
}

const samePath = (left, right) =>
    left.length === right.length && left.every((key, index) => key === right[index]);

/**
 * The verdict for one push. `apps` maps each app folder a changed file sits in to
 * its package.json before and after the push (null when absent); `json` maps each
 * of LOCKFILE, WEB_PACKAGE and BUNDLED that changed to its parsed contents before
 * and after; `native` lists the native app ids. Pure: everything it reads is given.
 */
export function classify({ files, apps = {}, json = {}, native }) {
    const all = (why) => ({ all: why });
    if (!Array.isArray(files) || files.length === 0) return all("no changed file to judge");
    if (!Array.isArray(native) || native.length === 0)
        return all("the native apps could not be read");
    const special = new Set([LOCKFILE, WEB_PACKAGE, BUNDLED]);
    const dirs = new Set();
    for (const file of files) {
        if (special.has(file)) continue;
        const match = APP_FILE.exec(file);
        if (!match || NOT_BUNDLES.has(match[1])) return all(`${file} is part of Polaris itself`);
        if (match[2].startsWith("manifest/")) return all(`${file} is part of the app's manifest`);
        dirs.add(match[1]);
    }
    if (dirs.size === 0) return all("no app's own files changed");

    const touched = [];
    for (const dir of [...dirs].sort()) {
        const { before, after } = apps[dir] ?? {};
        if (!isObject(before) || !isObject(after))
            return all(`dashboard/apps/${dir} is new or gone`);
        const id = after.polaris?.id;
        if (typeof id !== "string" || !APP_ID.test(id) || before.polaris?.id !== id)
            return all(`dashboard/apps/${dir} has no stable app id`);
        if (!isObject(after.polaris.catalog)) return all(`${id} is not in the published catalogue`);
        if (after.polaris.catalog.coreTables) return all(`${id} keeps tables in the core schema`);
        if (native.includes(id)) return all(`${id} is part of every Polaris`);
        const changed = diffPaths(before, after);
        if (!changed.every((path) => samePath(path, ["version"])))
            return all(`${id}'s package.json changed in more than its version`);
        if (compareVersions(after.version, before.version) !== 1)
            return all(`${id}'s version did not go up (${before.version} -> ${after.version})`);
        touched.push({ id, dir, name: after.name });
    }

    // What a version bump changes outside the app, and nothing else.
    const allowed = {
        [LOCKFILE]: () =>
            touched.flatMap(({ dir, name }) => [
                ["packages", `apps/${dir}`, "version"],
                ["packages", "apps/web", "devDependencies", name],
                ["packages", "apps/web", "dependencies", name]
            ]),
        [WEB_PACKAGE]: () =>
            touched.flatMap(({ name }) => [
                ["devDependencies", name],
                ["dependencies", name]
            ]),
        [BUNDLED]: ({ before, after }) =>
            Array.isArray(before) && Array.isArray(after)
                ? before.flatMap((entry, index) =>
                      touched.some(({ id }) => entry?.id === id && after[index]?.id === id)
                          ? [[index, "version"]]
                          : []
                  )
                : []
    };
    for (const file of files) {
        if (!special.has(file)) continue;
        const pair = json[file];
        if (!pair || pair.before === undefined || pair.after === undefined)
            return all(`${file} could not be read`);
        const accepted = allowed[file](pair);
        const extra = diffPaths(pair.before, pair.after).find(
            (path) => !accepted.some((ok) => samePath(ok, path))
        );
        if (extra)
            return all(
                `${file} changed beyond the apps' versions (${extra.join(".") || "the whole file"})`
            );
    }
    return { apps: touched.map(({ id, dir }) => ({ id, dir })) };
}

/** A file's contents at a commit, or null when it is not there. */
function show(commit, path) {
    try {
        return execFileSync("git", ["show", `${commit}:${path}`], {
            windowsHide: true,
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
            stdio: ["ignore", "pipe", "ignore"]
        });
    } catch {
        return null;
    }
}

function parse(text) {
    return text === null ? null : JSON.parse(text);
}

function main() {
    const [base, sha, list] = process.argv.slice(2);
    if (!base || !sha || !list)
        throw new Error("usage: app-only-publish.mjs <base> <sha> <files.txt>");
    const files = readFileSync(list, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const apps = {};
    const json = {};
    for (const file of files) {
        const match = APP_FILE.exec(file);
        if (match && !apps[match[1]] && ![LOCKFILE, WEB_PACKAGE, BUNDLED].includes(file)) {
            const path = `dashboard/apps/${match[1]}/package.json`;
            apps[match[1]] = { before: parse(show(base, path)), after: parse(show(sha, path)) };
        }
        if ([LOCKFILE, WEB_PACKAGE, BUNDLED].includes(file)) {
            json[file] = {
                before: parse(show(base, file)) ?? undefined,
                after: parse(show(sha, file)) ?? undefined
            };
        }
    }
    const native = nativeAppIds(show(sha, NATIVE_SOURCE));
    process.stdout.write(`${JSON.stringify(classify({ files, apps, json, native }))}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    try {
        main();
    } catch (error) {
        process.stderr.write(`${error.stack ?? error}\n`);
        process.exit(1);
    }
}
