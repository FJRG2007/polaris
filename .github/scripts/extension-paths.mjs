#!/usr/bin/env node
/**
 * Fails when a file the extension ships (extension-closure.mjs, one per line on
 * standard input) would not start extension-version-check.yml, and names it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { triggers, readTriggers } from "./workflow-triggers.mjs";

const workflow = readFileSync(fileURLToPath(new URL("../workflows/extension-version-check.yml", import.meta.url)), "utf8");
// A crate is listed as its folder: any file in it stands for the rest.
const shipped = readFileSync(0, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((path) => (path.endsWith("/") ? `${path}src/lib.rs` : path));

let missing = false;
for (const { event, keys } of readTriggers(workflow)) {
    if (!keys.paths) continue;
    for (const path of shipped.filter((path) => !triggers(keys.paths, path))) {
        console.error(`The extension ships ${path}, but on.${event} of extension-version-check.yml does not list it.`);
        missing = true;
    }
}
if (shipped.length === 0 || missing) process.exit(1);
