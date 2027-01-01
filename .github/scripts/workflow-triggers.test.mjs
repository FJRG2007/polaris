import * as url from "node:url";
import { test } from "node:test";
import * as path from "node:path";
import * as assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { triggers, readTriggers } from "./workflow-triggers.mjs";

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

/**
 * The checks every pull request gets, drafts included, and the clean-up after
 * one. Anything else waits for the draft to be marked ready (docs/ci.md): one
 * draft pushed 21 times in 90 minutes started 300 runs, 274 of them canceled.
 */
const onDrafts = new Set(["cache-cleanup.yml", "dashboard-ci.yml", "workflow-guards.yml"]);

test("a draft starts no job of an area workflow", () => {
    for (const name of files) {
        const source = readFileSync(path.join(workflows, name), "utf8").replace(/\r\n/g, "\n");
        const pull = readTriggers(source).find(({ event }) => event === "pull_request");
        if (!pull || onDrafts.has(name)) continue;
        assert.ok(pull.keys.types?.includes("ready_for_review"), `${name}: nothing starts it when a draft becomes ready`);
        for (const job of source.split(/^jobs:\n/m)[1].split(/^(?= {2}[\w-]+:\n)/m).filter((text) => /^ {2}[\w-]+:/.test(text))) {
            const condition = /^ {4}if: (.*)$/m.exec(job)?.[1] ?? "";
            // A job that needs another is skipped with it, unless it runs whatever happened before.
            if (/^ {4}needs:/m.test(job) && !/always\(\)/.test(condition)) continue;
            assert.match(
                condition,
                /!github\.event\.pull_request\.draft|github\.event_name != 'pull_request'/,
                `${name}: job ${job.trim().split(":")[0]} runs on a draft`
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
