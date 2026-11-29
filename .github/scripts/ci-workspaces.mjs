#!/usr/bin/env node
// The `-w <name>` arguments for the dashboard workspaces that define an npm
// script, narrowed to a set of workspaces or to everything outside it. Used by
// dashboard-ci.yml to keep the apps that ship on their own (the extension, the
// companion, the Stream Deck plugin, the site) in a job of their own, so a red
// test there never holds back the dashboard image.
//
//   npm query .workspace | node ci-workspaces.mjs <script> <only|except> [name ...]
//
// Prints nothing when no workspace matches; the caller decides what that means.

import * as process from "node:process";

/** The workspaces named by `npm query .workspace` that have `script`, filtered by `mode`. */
export function select(workspaces, script, mode, names) {
    const listed = new Set(names);
    return workspaces
        .filter((workspace) => typeof workspace?.scripts?.[script] === "string")
        .filter((workspace) => (mode === "only" ? listed.has(workspace.name) : !listed.has(workspace.name)))
        .map((workspace) => workspace.name);
}

/** `-w a -w b`, the form npm takes them in. */
export function asArguments(names) {
    return names.map((name) => `-w ${name}`).join(" ");
}

async function main() {
    const [script, mode, ...names] = process.argv.slice(2);
    if (!script || (mode !== "only" && mode !== "except")) {
        console.error("usage: ci-workspaces.mjs <script> <only|except> [name ...]");
        process.exit(2);
    }
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    const workspaces = JSON.parse(raw);
    if (!Array.isArray(workspaces)) throw new Error("npm query did not answer with a list");
    for (const name of names) {
        if (!workspaces.some((workspace) => workspace?.name === name)) {
            throw new Error(`no workspace is called ${name}`);
        }
    }
    const selected = select(workspaces, script, mode, names);
    if (selected.some((name) => !/^[@a-z0-9/._-]+$/.test(name))) throw new Error("unexpected workspace name");
    process.stdout.write(asArguments(selected));
}

// Run as a script, not when the test imports it.
if (process.argv[1]?.endsWith("ci-workspaces.mjs")) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
