// node --test .github/scripts/ci-tree-pass.test.mjs

import { test } from "node:test";
import * as assert from "node:assert/strict";
import { findRecord, recordName } from "./ci-tree-pass.mjs";

const options = (artifacts, status = 200) => ({
    repository: "owner/repo",
    repositoryId: 7,
    token: "t",
    fetchImpl: async () => ({ ok: status === 200, status, json: async () => ({ artifacts }) })
});
const run = (id, extra = {}) => ({ id, repository_id: 7, head_repository_id: 7, ...extra });

test("a record names the scope and the tree", () => {
    assert.equal(recordName("web", "abc"), "ci-pass-web-abc");
});

test("a record from this repository's own run counts", async () => {
    assert.equal(await findRecord("ci-pass-web-abc", options([{ name: "ci-pass-web-abc", expired: false, workflow_run: run(42) }])), "42");
});

test("a fork's record, an expired one or another name never counts", async () => {
    const artifacts = [
        { name: "ci-pass-web-abc", expired: false, workflow_run: run(1, { head_repository_id: 99 }) },
        { name: "ci-pass-web-abc", expired: true, workflow_run: run(2) },
        { name: "ci-pass-web-abcd", expired: false, workflow_run: run(3) }
    ];
    assert.equal(await findRecord("ci-pass-web-abc", options(artifacts)), null);
});

test("an API refusal is an error, which the caller turns into running the work", async () => {
    await assert.rejects(findRecord("ci-pass-web-abc", options([], 403)));
});
