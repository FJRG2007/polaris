import * as url from "node:url";
import { test } from "node:test";
import * as path from "node:path";
import * as assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

/**
 * A workflow starts only when something it checks changed (docs/bugs/ci-and-releases/BUG-0278).
 *
 * Free runner minutes are limited, and a workflow with no path filter on its
 * push or pull_request trigger starts a runner for any change at all - a bug
 * report included - even when its first job only decides there is nothing to
 * do. This repository requires no check to merge, so the filter belongs on the
 * trigger itself, where a change elsewhere starts nothing.
 *
 * GitHub's filter rules (docs: "Filter pattern cheat sheet"): `*` stops at a
 * slash, `**` does not, a `!` pattern excludes, and the last pattern a path
 * matches decides.
 */

const workflows = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "workflows");

/** A GitHub filter pattern as a regular expression over a whole path. */
export function patternToRegExp(pattern) {
    let out = "";
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];
        if (char === "*" && pattern[i + 1] === "*") {
            if (pattern[i + 2] === "/") {
                out += "(?:.*/)?";
                i += 2;
            } else {
                out += ".*";
                i += 1;
            }
        } else if (char === "*") {
            out += "[^/]*";
        } else if (char === "?") {
            out += "[^/]";
        } else if (char === "[") {
            const end = pattern.indexOf("]", i);
            out += pattern.slice(i, end + 1);
            i = end;
        } else {
            out += char.replace(/[.+^${}()|\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${out}$`);
}

/** Whether a changed file starts a trigger with these `paths`. */
export function triggers(paths, file) {
    let hit = false;
    for (const raw of paths) {
        const exclude = raw.startsWith("!");
        if (patternToRegExp(exclude ? raw.slice(1) : raw).test(file)) hit = !exclude;
    }
    return hit;
}

/** The push and pull_request triggers of a workflow, with their filters. */
export function readTriggers(source) {
    const lines = source.split("\n");
    const start = lines.findIndex((line) => /^on:\s*$/.test(line));
    if (start < 0) return [];
    const found = [];
    let current = null;
    let list = null;
    for (const line of lines.slice(start + 1)) {
        if (/^\S/.test(line)) break;
        const event = /^ {2}([a-z_]+):/.exec(line);
        if (event) {
            current = { event: event[1], keys: {} };
            found.push(current);
            list = null;
            continue;
        }
        const key = /^ {4}([a-z-]+):\s*(.*)$/.exec(line);
        if (key && current) {
            const inline = /^\[(.*)\]$/.exec(key[2].trim());
            list = inline ? inline[1].split(",").map((item) => unquote(item)) : [];
            current.keys[key[1]] = list;
            continue;
        }
        const item = /^ {6}- (.+)$/.exec(line);
        if (item && list) list.push(unquote(item[1]));
    }
    return found.filter((entry) => entry.event === "push" || entry.event === "pull_request");
}

function unquote(text) {
    return text.trim().replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
}

const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));

/**
 * Triggers that check no change, so a path filter has no meaning on them: a
 * push of tags only (a release) and a pull_request only for `closed` (clean-up
 * after a pull request ends, whatever it changed).
 */
function checksNoChange({ event, keys }) {
    if (event === "push" && keys.tags && !keys.branches && !keys.paths) return true;
    return event === "pull_request" && keys.types?.length === 1 && keys.types[0] === "closed";
}

/**
 * Workflows a bug report is meant to start: the one that adds each new report
 * to the ledger's index on main. Its README is never a trigger.
 */
const ledgerIndexers = new Set(["bug-ledger-index.yml"]);

test("every push and pull_request trigger is filtered by path", () => {
    for (const name of files) {
        for (const { event, keys } of readTriggers(readFileSync(path.join(workflows, name), "utf8"))) {
            if (checksNoChange({ event, keys })) continue;
            assert.ok(
                keys.paths || keys["paths-ignore"],
                `${name}: on.${event} has no path filter, so any change starts it - a bug report included`
            );
        }
    }
});

test("a bug or vulnerability report starts no workflow", () => {
    const reports = [
        "docs/bugs/ci-and-releases/BUG-0278-workflows-started-for-nothing.md",
        "docs/bugs/BUG-0278-workflows-started-for-nothing.md",
        "docs/bugs/README.md",
        "docs/vulnerabilities/VULN-0001-example.md",
        "docs/vulnerabilities/README.md"
    ];
    for (const name of files) {
        for (const { event, keys } of readTriggers(readFileSync(path.join(workflows, name), "utf8"))) {
            if (checksNoChange({ event, keys })) continue;
            for (const file of reports) {
                if (ledgerIndexers.has(name) && /^docs\/bugs\/(?:[a-z-]+\/)?BUG-/.test(file)) continue;
                const starts = keys.paths
                    ? triggers(keys.paths, file)
                    : !triggers(keys["paths-ignore"] ?? [], file);
                assert.equal(starts, false, `${name}: on.${event} starts for ${file}`);
            }
        }
    }
});

test("the ledger's index never starts itself", () => {
    for (const name of ledgerIndexers) {
        for (const { event, keys } of readTriggers(readFileSync(path.join(workflows, name), "utf8"))) {
            assert.equal(event, "push", `${name}: runs only for what reached main`);
            assert.deepEqual(keys.branches, ["main"]);
            assert.equal(triggers(keys.paths, "docs/bugs/README.md"), false);
            assert.equal(triggers(keys.paths, "docs/bugs/calls/BUG-0001-a.md"), true);
            assert.equal(triggers(keys.paths, "docs/bugs/BUG-0001-a.md"), true, "a report not yet in a folder is indexed too");
        }
    }
});

// GitHub blocks pull_request_target in public repositories by default since
// 2026-12-02; a workflow on it ends in startup_failure with no job (BUG-0340).
test("no workflow relies on pull_request_target", () => {
    for (const name of files) {
        const source = readFileSync(path.join(workflows, name), "utf8");
        assert.equal(/^ {2}pull_request_target:/m.test(source), false, `${name}: on.pull_request_target is blocked, the run never starts`);
    }
});

test("the filter rules match GitHub's", () => {
    assert.equal(triggers(["dashboard/**", "!dashboard/docs/**"], "dashboard/apps/web/a.ts"), true);
    assert.equal(triggers(["dashboard/**", "!dashboard/docs/**"], "dashboard/docs/a.md"), false);
    assert.equal(triggers(["!dashboard/*.md", "dashboard/**"], "dashboard/README.md"), true);
    assert.equal(triggers(["dashboard/*.md"], "dashboard/sub/README.md"), false);
    assert.equal(triggers(["**/*.md"], "README.md"), true);
    assert.equal(triggers(["clients/desktop/**", "!clients/desktop/*.md"], "clients/desktop/README.md"), false);
    assert.equal(triggers(["clients/desktop/**", "!clients/desktop/*.md"], "clients/desktop/src/renderer/fonts/NOTICE.md"), true);
    assert.equal(triggers(["dashboard/apps/web/src/app/(app)/polar/**"], "dashboard/apps/web/src/app/(app)/polar/page.tsx"), true);
});

test("the trigger reader sees inline and block lists", () => {
    const parsed = readTriggers(
        "on:\n  push:\n    branches: [main]\n    paths:\n      - \"a/**\"\n      - '!a/b'\n  pull_request:\n  workflow_dispatch:\njobs:\n"
    );
    assert.deepEqual(parsed, [
        { event: "push", keys: { branches: ["main"], paths: ["a/**", "!a/b"] } },
        { event: "pull_request", keys: {} }
    ]);
    assert.equal(checksNoChange(readTriggers("on:\n  pull_request:\n    types: [closed]\njobs:\n")[0]), true);
    assert.equal(checksNoChange(readTriggers("on:\n  pull_request:\n    types: [opened, closed]\njobs:\n")[0]), false);
});
