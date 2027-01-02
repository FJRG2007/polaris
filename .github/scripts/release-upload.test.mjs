/**
 * A file on a release people read is never left deleted by one failed upload.
 * `gh` is a stand-in that fails as many times as it is told to.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const script = join(dirname(fileURLToPath(import.meta.url)), "release-upload.sh");

function upload(failures, files) {
    const dir = mkdtempSync(join(tmpdir(), "release-upload-"));
    writeFileSync(join(dir, "calls"), "");
    writeFileSync(
        join(dir, "gh"),
        `#!/usr/bin/env bash\necho "$*" >> calls\n[ "$(wc -l < calls)" -gt ${failures} ]\n`
    );
    chmodSync(join(dir, "gh"), 0o755);
    const run = spawnSync("bash", ["-c", 'PATH="$PWD:$PATH" bash "$0" "$@"', script, "app-catalog", ...files], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GH_REPO: "", GITHUB_REPOSITORY: "acme/app", RELEASE_UPLOAD_WAIT: "0" }
    });
    return { status: run.status, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n") };
}

test("tries again until the file is there, then goes on to the next", () => {
    const { status, calls } = upload(2, ["catalog.json", "catalog.json.sig"]);
    assert.equal(status, 0);
    assert.deepEqual(
        calls.map((call) => call.split(" ").at(-1)),
        ["catalog.json", "catalog.json", "catalog.json", "catalog.json.sig"]
    );
    assert.equal(calls[0], "release upload app-catalog -R acme/app --clobber catalog.json");
});

test("fails the job when it never gets there, and leaves the signature alone", () => {
    const { status, calls } = upload(99, ["catalog.json", "catalog.json.sig"]);
    assert.equal(status, 1);
    assert.equal(calls.length, 6);
    assert.ok(calls.every((call) => call.endsWith("catalog.json")));
});
