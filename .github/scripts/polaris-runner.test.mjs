// The guard: no workflow can send a stranger's code to a self-hosted runner, and
// the picker only answers self-hosted for a trusted run while the runners are up.

import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { cancelledUnserved, pick, trusted, vmLabel, waitedTooLong } from "../actions/polaris-runner/pick.mjs";

const REPO = "example-owner/example-repo";
const pr = (over = {}) => ({
    pull_request: {
        head: { repo: { full_name: REPO } },
        base: { repo: { full_name: REPO } },
        author_association: "OWNER",
        user: { type: "User" },
        ...over
    }
});
const context = (event, payload = {}, ref = "refs/heads/trunk") => ({
    event,
    ref,
    repository: REPO,
    payload: { repository: { default_branch: "trunk" }, ...payload }
});

test("trusted: the default branch, tags, by hand, and a writer's own branch", () => {
    assert.ok(trusted(context("push")));
    assert.ok(trusted(context("push", {}, "refs/tags/v1")));
    assert.ok(trusted(context("workflow_dispatch")));
    assert.ok(trusted(context("pull_request", pr())));
});

test("never trusted: forks, outsiders, bots, pull_request_target, other events", () => {
    const fork = pr({ head: { repo: { full_name: "someone/example-repo" } } });
    assert.ok(!trusted(context("pull_request", fork)));
    assert.ok(!trusted(context("pull_request_target", fork)));
    assert.ok(!trusted(context("pull_request_target", pr())));
    assert.ok(!trusted(context("pull_request", pr({ author_association: "CONTRIBUTOR" }))));
    assert.ok(!trusted(context("pull_request", pr({ user: { type: "Bot" } }))));
    assert.ok(!trusted(context("pull_request", pr({ head: { repo: null } }))));
    assert.ok(!trusted(context("pull_request")));
    assert.ok(!trusted(context("push", {}, "refs/heads/someone")));
    for (const event of ["issue_comment", "workflow_run", "merge_group", "schedule"]) {
        assert.ok(!trusted(context(event)), event);
    }
});

const job = (over) => ({
    status: "completed",
    conclusion: "cancelled",
    runner_name: "",
    labels: ["ubuntu-latest"],
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:30:00Z",
    completed_at: "2026-01-01T00:30:00Z",
    ...over
});

test("starvation is measured: a long wait, or a job cancelled with no machine", () => {
    const own = job({ status: "in_progress", runner_name: "r1" });
    assert.ok(waitedTooLong([own], "r1"));
    assert.ok(!waitedTooLong([{ ...own, started_at: "2026-01-01T00:01:00Z" }], "r1"));
    assert.ok(cancelledUnserved([job({})]));
    assert.ok(!cancelledUnserved([job({ runner_name: "r1" })]));
    assert.ok(!cancelledUnserved([job({ completed_at: "2026-01-01T00:00:30Z" })]));
    assert.ok(!cancelledUnserved([job({ labels: ["macos-26"] })]));
});

const choice = (over = {}) => JSON.stringify({ label: "polaris-ci", mode: "failover", until: 2000, ...over });
const starved = async () => [job({ status: "in_progress", runner_name: "r1" })];
const base = {
    raw: choice(),
    workflow: "ci.yml",
    context: context("push"),
    attempt: 1,
    runnerName: "r1",
    listJobs: starved,
    queuedRuns: async () => 3,
    now: 1_000_000
};

test("each mode, per workflow", async () => {
    assert.equal(await pick(base), "polaris-ci");
    assert.equal(await pick({ ...base, listJobs: async () => [] }), "");
    assert.equal(await pick({ ...base, raw: choice({ mode: "github" }) }), "");
    assert.equal(await pick({ ...base, raw: choice({ mode: "primary" }), listJobs: async () => [] }), "polaris-ci");
    assert.equal(await pick({ ...base, raw: choice({ mode: "balance", free: 1, waiting: 1 }) }), "polaris-ci");
    assert.equal(await pick({ ...base, raw: choice({ mode: "balance", free: 0 }) }), "");
    assert.equal(await pick({ ...base, raw: choice({ workflows: { "ci.yml": "github" } }) }), "");
});

test("no mode reaches self-hosted for an untrusted run, or with the runners down", async () => {
    for (const mode of ["failover", "primary", "balance"]) {
        const raw = choice({ mode, free: 4 });
        for (const bad of [context("pull_request_target", pr()), context("pull_request"), context("issue_comment")]) {
            assert.equal(await pick({ ...base, raw, context: bad }), "", mode);
        }
        assert.equal(await pick({ ...base, raw, now: 3_000_000 }), "", mode);
    }
    assert.equal(await pick({ ...base, raw: choice({ label: "self-hosted" }) }), "");
    assert.equal(await pick({ ...base, raw: "" }), "");
    const broken = async () => {
        throw new Error("unreachable");
    };
    assert.equal(await pick({ ...base, listJobs: broken }), "");
});

test("a virtual-machine pool is only named for a run that goes to Polaris", async () => {
    for (const mode of ["failover", "primary", "balance"]) {
        const raw = choice({ mode, free: 4, vm: "polaris-vm" });
        const named = async (over) => vmLabel(await pick({ ...base, raw, ...over }), raw, base.workflow, over.now ?? base.now);
        assert.equal(await named({}), "polaris-vm", mode);
        for (const bad of [context("pull_request_target", pr()), context("pull_request"), context("issue_comment")]) {
            assert.equal(await named({ context: bad }), "", mode);
        }
        const fork = context("pull_request", pr({ head: { repo: { full_name: "someone/example-repo" } } }));
        assert.equal(await named({ context: fork }), "", mode);
        assert.equal(await named({ now: 3_000_000 }), "", mode);
    }
    assert.equal(vmLabel("polaris-ci", choice({ vm: "self-hosted" }), "ci.yml", base.now), "");
    assert.equal(vmLabel("polaris-ci", choice(), "ci.yml", base.now), "");
});

test("the credential that publishes images is never reachable from a pull request", () => {
    const text = readFileSync(fileURLToPath(new URL("../workflows/dashboard-publish.yml", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
    assert.ok(!/^\s*(pull_request|pull_request_target|workflow_run|issue_comment):/m.test(text));
    const top = /^permissions:\n((?: {2}.*\n)+)/m.exec(text)[1];
    assert.ok(!top.includes("write"), "no write permission for every job");
    assert.match(text, /^ {2}PUBLISH: \$\{\{ \(github\.ref == 'refs\/heads\/main' \|\| startsWith\(github\.ref, 'refs\/tags\/'\)\) && /m);
});

// Everything a `runs-on` in this repository may say.
const HOSTED_LABEL = /^(ubuntu|windows|macos)-[a-z0-9.-]+$/;
const EXPRESSIONS = [
    /^\$\{\{ matrix\.(os|runner) \}\}$/,
    // The answer of the step above, which is where the trust rules live.
    /^\$\{\{ needs\.[\w-]+\.outputs\.(label|vm_label|web_runner) \|\| 'ubuntu-[a-z0-9.]+' \}\}$/
];

// The steps before that answer, which carry the same rules themselves: word for
// word, so none of the conditions can be dropped without failing here.
const FIRST_STEPS =
    "${{ github.event_name == 'pull_request'" +
    " && github.event.pull_request.head.repo.full_name == github.repository" +
    " && github.event.pull_request.user.type == 'User'" +
    ` && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.pull_request.author_association)` +
    " && vars.POLARIS_QUICK || 'ubuntu-latest' }}";

test("no workflow can send a fork's pull request to a self-hosted runner", () => {
    const folder = fileURLToPath(new URL("../workflows/", import.meta.url));
    for (const name of readdirSync(folder).filter((file) => /\.ya?ml$/.test(file))) {
        const text = readFileSync(folder + name, "utf8").replace(/^\s*#.*$/gm, "");
        const strangers = /^\s*pull_request_target:/m.test(text);
        for (const [, raw] of text.matchAll(/^\s*runs-on:(.*)$/gm)) {
            const value = raw.replace(/\s+#.*$/, "").trim();
            const fine = HOSTED_LABEL.test(value) || (!strangers && (value === FIRST_STEPS || EXPRESSIONS.some((form) => form.test(value))));
            assert.ok(fine, `${name}: runs-on "${value}" is not on the allowed list`);
            if (value.includes("outputs.")) assert.match(text, /uses: \.\/\.github\/actions\/polaris-runner/, name);
        }
        for (const [, value] of text.matchAll(/^\s*(?:- )?(?:os|runner):\s+([^\s#{[]+)\s*$/gm)) {
            if (value === "linux" || value === "macos" || value === "windows") continue;
            assert.match(value, HOSTED_LABEL, `${name}: matrix runner "${value}"`);
        }
        assert.ok(!/["']?(?:runner|os)["']?\s*:\s*["']?(self-hosted|polaris)/.test(text), name);
    }
});

test("a trouble flag moves a failover run at once, and no other run", async () => {
    const degraded = choice({ degraded: true });
    const quiet = async () => [];
    assert.equal(await pick({ ...base, raw: degraded, listJobs: quiet }), "polaris-ci");
    assert.equal(await pick({ ...base, raw: choice({ degraded: true, mode: "github" }), listJobs: quiet }), "");
    assert.equal(await pick({ ...base, raw: choice({ degraded: true, until: 0 }), listJobs: quiet }), "");
    const fork = context("pull_request", { pull_request: pr({ head: { repo: { full_name: "someone/fork" } } }) });
    assert.equal(await pick({ ...base, context: fork, raw: degraded, listJobs: quiet }), "");
});
