#!/usr/bin/env node
// Say whether a dashboard/package-lock.json change between two commits changes
// any dependency, as opposed to only a workspace package's own `version`.
//
//   node .github/scripts/npm-lock-reaches.mjs <before> <after>                 # the installed tree
//   node .github/scripts/npm-lock-reaches.mjs <before> <after> "" packages/x  # what those workspaces reach
//
// Prints true or false. The extension's version rule bumps its package.json on
// nearly every pull request, and the lockfile records every workspace's version,
// so the file "changed" on almost every merge and started every job that watched
// it - the Rust core's five-platform matrix and the cache warm-up included - for
// a change that installs nothing new. This is the npm side of lock-reaches.py.
//
// With no workspace named, it compares the installed tree: every entry under a
// `node_modules/` path. A workspace's own entry is left out, since its fields
// (version, declared dependencies) come from its package.json, which the path
// filters already watch. With workspaces named (relative to dashboard/, "" for
// the root), it compares only what `npm ci -w <those>` installs: their own
// entries without `version`, and every entry their dependencies resolve to,
// transitively.
//
// Anything it cannot read - a commit without the file, a lockfile it does not
// understand - answers true: an unreadable lock is a reason to run.

import * as process from "node:process";
import * as child from "node:child_process";

const LOCKFILE = "dashboard/package-lock.json";
const FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];

/** A key that is a workspace's own entry rather than an installed package. */
function isWorkspace(key) {
    return key !== "" && !key.startsWith("node_modules/") && !key.includes("/node_modules/");
}

/** The entry with `version` removed, for a workspace or the root. */
function withoutVersion(entry) {
    const { version, ...rest } = entry ?? {};
    return rest;
}

/** The key `name` resolves to when required from the package at `from`, the way Node walks up. */
function resolve(packages, from, name) {
    let base = from;
    for (;;) {
        const key = `${base ? `${base}/` : ""}node_modules/${name}`;
        if (key in packages) return key;
        if (base === "") return null;
        const at = base.lastIndexOf("node_modules/");
        base = at <= 0 ? "" : base.slice(0, at - 1);
    }
}

/** What `npm ci -w <workspaces>` reaches, as a key -> entry map. */
export function closure(lock, workspaces) {
    const packages = lock.packages ?? {};
    const reached = {};
    const queue = [...workspaces];
    while (queue.length) {
        const key = queue.shift();
        if (key in reached) continue;
        const entry = packages[key];
        if (entry === undefined) {
            reached[key] = null;
            continue;
        }
        if (entry.link) {
            reached[key] = entry;
            queue.push(entry.resolved);
            continue;
        }
        const own = key === "" || isWorkspace(key);
        reached[key] = own ? withoutVersion(entry) : entry;
        for (const field of FIELDS) {
            // Only a workspace or the root installs its devDependencies.
            if (field === "devDependencies" && !own) continue;
            for (const name of Object.keys(entry[field] ?? {})) {
                const target = resolve(packages, key, name);
                if (target === null) reached[`${key}>${name}`] = null;
                else queue.push(target);
            }
        }
    }
    return reached;
}

/** The installed tree: every package entry, workspaces and the root left out. */
export function installed(lock) {
    const packages = lock.packages ?? {};
    return Object.fromEntries(Object.entries(packages).filter(([key]) => key !== "" && !isWorkspace(key)));
}

/** Stable JSON, so two equal maps compare equal whatever their key order. */
function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

/** True when the two lockfiles differ in anything but workspace versions, within the scope asked. */
export function reaches(before, after, workspaces = []) {
    if (!before?.packages || !after?.packages || before.lockfileVersion !== after.lockfileVersion) return true;
    const scope = (lock) => (workspaces.length ? closure(lock, workspaces) : installed(lock));
    return canonical(scope(before)) !== canonical(scope(after));
}

function read(ref) {
    try {
        return JSON.parse(child.execFileSync("git", ["show", `${ref}:${LOCKFILE}`], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
        return null;
    }
}

if (process.argv[1]?.endsWith("npm-lock-reaches.mjs")) {
    const [before, after, ...workspaces] = process.argv.slice(2);
    if (!before || !after) {
        console.error("usage: npm-lock-reaches.mjs <before> <after> [workspace ...]");
        process.exit(2);
    }
    console.log(reaches(read(before), read(after), workspaces) ? "true" : "false");
}
