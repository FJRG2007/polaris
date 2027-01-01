import { test } from "node:test";
import * as assert from "node:assert/strict";
import { parseArgs, superseded } from "./publish-superseded.mjs";

const wanted = parseArgs(["dashboard=Tag the dashboard", "vision=Tag the vision worker"]);

/** An API answering one later run. */
function api({ conclusion = null, ahead = "ahead", steps = [], event = "push", title = "", id = 20, seen = [] } = {}) {
    return async (path) => {
        seen.push(path);
        if (path.startsWith("actions/workflows/")) return { workflow_runs: [{ id, head_sha: "new", conclusion, event, display_title: title }] };
        if (path.startsWith("compare/")) return { status: ahead };
        return { jobs: [{ name: "tag", conclusion: "success", steps }] };
    };
}

const ask = (options) => superseded(wanted, { api: api(options), sha: "old", runId: "10" });

test("a newer run that succeeded supersedes everything", async () => {
    assert.deepEqual(await ask({ conclusion: "success" }), { dashboard: true, vision: true });
});

test("a newer run still going supersedes only what it has tagged", async () => {
    const steps = [{ name: "Tag the dashboard", conclusion: "success" }, { name: "Tag the vision worker", conclusion: "skipped" }];
    assert.deepEqual(await ask({ steps }), { dashboard: true, vision: false });
});

test("a newer run that published nothing supersedes nothing", async () => {
    assert.deepEqual(await ask({ conclusion: "failure" }), { dashboard: false, vision: false });
});

test("an older commit, an earlier run and a dry run do not count", async () => {
    const none = { dashboard: false, vision: false };
    assert.deepEqual(await ask({ conclusion: "success", ahead: "behind" }), none);
    assert.deepEqual(await ask({ conclusion: "success", id: 5 }), none);
    assert.deepEqual(await ask({ conclusion: "success", event: "workflow_dispatch", title: "Dry run on x" }), none);
});

test("an API that cannot be read fails rather than moving a tag", async () => {
    await assert.rejects(superseded(wanted, { api: async () => { throw new Error("500"); }, sha: "old", runId: "10" }));
});
