import * as url from "node:url";
import { test } from "node:test";
import * as path from "node:path";
import { readFileSync } from "node:fs";
import * as assert from "node:assert/strict";
import { FILE, problems, publishTag, tagName } from "./circleci-runner.mjs";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..");
const committed = readFileSync(path.join(root, FILE), "utf8").replace(/\r\n/g, "\n");

test("the committed file only decrypts and boots", () => {
    assert.deepEqual(problems(committed, committed), []);
});

test("anything more is refused, even when the generator renders it", () => {
    const extras = [
        committed.replace("    steps:\n", "    steps:\n      - checkout\n"),
        committed.replace("    steps:\n", "    steps:\n      - run: env\n"),
        committed.replace("| bash\n", "| bash\n            env\n"),
        committed.replace("| gunzip | bash", "| gunzip | tee copy | bash"),
        committed.replace("version: 2.1\n", "version: 2.1\norbs:\n  x: y/z@1\n")
    ];
    for (const content of extras) {
        assert.notEqual(content, committed);
        assert.notDeepEqual(problems(content, content), []);
    }
    assert.notDeepEqual(problems(committed, `${committed}#\n`), []);
});

function github(held) {
    const calls = [];
    const gh = (args) => {
        calls.push(args);
        if (args.includes("-f")) return "{}";
        if (held === null) throw Object.assign(new Error("gh"), { stderr: "gh: Not Found (HTTP 404)" });
        return held;
    };
    return { calls, gh };
}

test("a tag is created once and never moved", () => {
    const input = { content: committed, repo: "o/r", sha: "abc" };
    const fresh = github(null);
    assert.equal(publishTag({ ...input, gh: fresh.gh }).created, true);
    const ref = `ref=refs/tags/${tagName(committed)}`;
    assert.deepEqual(fresh.calls[1], ["api", "repos/o/r/git/refs", "-f", ref, "-f", "sha=abc"]);

    const there = github(committed);
    assert.equal(publishTag({ ...input, gh: there.gh }).created, false);
    assert.equal(there.calls.length, 1);

    const moved = github("other");
    assert.throws(() => publishTag({ ...input, gh: moved.gh }), /never move/);
    assert.equal(moved.calls.length, 1);
});
