import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

/**
 * A dashboard image is pullable from the moment `:latest` names it, so its
 * integrity manifest has to be on the `integrity` branch before then. It used to
 * be published after the tag: a server that updated in that window had its pages
 * checked against a build GitHub had no manifest for yet, and the new build's
 * files read as changed - the warning and the locked password fields on a server
 * serving exactly what CI built (docs/bugs/accounts-and-security/BUG-0330).
 */

const workflow = readFileSync(
    join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "..",
        ".github",
        "workflows",
        "dashboard-publish.yml"
    ),
    "utf8"
);

/** The text of one job's block. */
function job(id) {
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line === `  ${id}:`);
    assert.ok(start >= 0, `job ${id} exists`);
    const end = lines.findIndex(
        (line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)
    );
    return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

/** The ids a job's `needs:` names. */
function needs(id) {
    const line = /^ {4}needs:\s*\[([^\]]*)\]/m.exec(job(id));
    return line ? line[1].split(",").map((name) => name.trim()) : [];
}

test("the integrity manifest is published without waiting for the tag", () => {
    assert.ok(!needs("integrity").includes("tag"));
    assert.doesNotMatch(job("integrity"), /needs\.tag\./);
});

test("the dashboard is tagged only once its manifest is published", () => {
    assert.ok(needs("tag").includes("integrity"));
    const step = /- name: Tag the dashboard\n\s+if: \$\{\{([^}]*)\}\}/.exec(job("tag"));
    assert.ok(step, "the dashboard tag step exists");
    assert.match(step[1], /needs\.integrity\.result == 'success'/);
});

test("a dashboard held back for its manifest turns the run red", () => {
    assert.match(
        job("tag"),
        /- name: Report a dashboard held back for its integrity manifest\n\s+if: \$\{\{[^}]*needs\.integrity\.result != 'success'[^}]*\}\}/
    );
});

test("nothing published waits on the CircleCI runner tag", () => {
    const named = workflow
        .split("\n")
        .filter((line) => !line.trim().startsWith("#") && line.includes("circleci-runner-tag"));
    assert.deepEqual(named, ["  circleci-runner-tag:"]);
    assert.match(job("circleci-runner-tag"), /^ {4}continue-on-error: true$/m);
    assert.doesNotMatch(job("circleci-runner-tag"), /^ {4}needs:/m);
});
