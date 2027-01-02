/** The refs mirror, against real repositories on disk. */

import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { authEnv, mirrorRefs, parseRefs, planRefs, refusal } from "./mirror-refs.mjs";

// Only throwaway repositories here: a machine's own git settings and hooks have
// no say in what they do.
process.env.GIT_CONFIG_GLOBAL = join(tmpdir(), "polaris-no-such-gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";

const git = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** A source with work, an empty mirror, and a checkout that pushes to the source. */
function setup(t) {
    const root = mkdtempSync(join(tmpdir(), "mirror-refs-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, "source.git");
    const mirror = join(root, "mirror.git");
    const work = join(root, "work");
    for (const bare of [source, mirror]) execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare], { windowsHide: true });
    execFileSync("git", ["init", "-q", "-b", "main", work], { windowsHide: true });
    git(work, "config", "user.email", "test@example.com");
    git(work, "config", "user.name", "Test");
    git(work, "config", "commit.gpgsign", "false");
    git(work, "remote", "add", "origin", source);
    const commit = (text) => {
        writeFileSync(join(work, "file.txt"), text);
        git(work, "add", ".");
        git(work, "commit", "-q", "-m", text);
    };
    commit("one");
    git(work, "push", "-q", "origin", "main");
    const run = (options = {}) => mirrorRefs({ sourceUrl: source, mirrorUrl: mirror, log: () => {}, ...options });
    const refs = (bare) => Object.fromEntries(parseRefs(git(work, "ls-remote", bare)));
    return { source, mirror, work, commit, run, refs };
}

test("branches, tags and annotated tags arrive, and a second run has nothing to do", (t) => {
    const s = setup(t);
    git(s.work, "push", "-q", "origin", "main:refs/heads/feat/a-b");
    git(s.work, "tag", "v1");
    git(s.work, "tag", "-a", "v2", "-m", "two");
    git(s.work, "push", "-q", "origin", "v1", "v2");
    assert.equal(s.run().push[0], "refs/heads/main");
    assert.deepEqual(s.refs(s.mirror), s.refs(s.source));
    assert.equal(Object.keys(s.refs(s.mirror)).length, 4);
    assert.deepEqual(s.run(), { push: [], remove: [] });
});

test("GitHub's pull request refs are not carried", (t) => {
    const s = setup(t);
    git(s.work, "push", "-q", "origin", "main:refs/pull/7/head");
    s.run();
    assert.doesNotMatch(git(s.work, "ls-remote", s.mirror), /refs\/pull/);
});

test("a moved branch, a moved tag and a deleted branch are followed", (t) => {
    const s = setup(t);
    git(s.work, "push", "-q", "origin", "main:refs/heads/gone", "main:refs/heads/rebased", "main:refs/tags/rolling");
    s.run();
    s.commit("two");
    git(s.work, "push", "-q", "origin", "main", "+main:refs/tags/rolling", ":refs/heads/gone");
    git(s.work, "checkout", "-q", "--orphan", "other");
    s.commit("three");
    git(s.work, "push", "-q", "origin", "+other:refs/heads/rebased");
    assert.deepEqual(s.run().remove, ["refs/heads/gone"]);
    assert.deepEqual(s.refs(s.mirror), s.refs(s.source));
});

test("a main that was rewritten on the source changes nothing on the mirror", (t) => {
    const s = setup(t);
    s.commit("two");
    git(s.work, "push", "-q", "origin", "main");
    s.run();
    const before = s.refs(s.mirror);
    git(s.work, "reset", "-q", "--hard", "HEAD~1");
    s.commit("hostile");
    git(s.work, "push", "-q", "origin", "+main", "main:refs/heads/new");
    assert.throws(() => s.run(), /does not contain the mirror's/);
    assert.throws(() => s.run({ allowMassDelete: true }), /does not contain the mirror's/);
    assert.deepEqual(s.refs(s.mirror), before);
});

test("a main wound back to an older commit is refused too", (t) => {
    const s = setup(t);
    s.commit("two");
    git(s.work, "push", "-q", "origin", "main");
    s.run();
    git(s.work, "push", "-q", "origin", "+HEAD~1:refs/heads/main");
    assert.throws(() => s.run(), /does not contain the mirror's/);
});

test("an emptied source changes nothing on the mirror", (t) => {
    const s = setup(t);
    s.run();
    const before = s.refs(s.mirror);
    git(s.source, "update-ref", "-d", "refs/heads/main");
    assert.throws(() => s.run(), /no main branch/);
    assert.deepEqual(s.refs(s.mirror), before);
});

test("a source that cannot be reached changes nothing on the mirror", (t) => {
    const s = setup(t);
    s.run();
    const before = s.refs(s.mirror);
    assert.throws(() => s.run({ sourceUrl: `${s.source}-missing` }));
    assert.deepEqual(s.refs(s.mirror), before);
});

test("a mass deletion needs to be asked for", () => {
    const main = ["refs/heads/main", "a"];
    const mirror = new Map([main, ...Array.from({ length: 100 }, (_, i) => [`refs/heads/b${i}`, "a"])]);
    const source = new Map([main]);
    const plan = planRefs(source, mirror);
    assert.match(refusal(source, mirror, plan), /100 of the mirror's 101 refs/);
    assert.equal(refusal(source, mirror, plan, true), null);
    const few = new Map([...mirror].slice(0, 60));
    assert.equal(refusal(few, mirror, planRefs(few, mirror)), null);
});

test("the token travels in git's environment, never in the address", () => {
    const env = authEnv("https://gitlab.example/a/b.git", "fixture-token");
    assert.equal(env.GIT_CONFIG_KEY_0, "http.https://gitlab.example/.extraHeader");
    const basic = env.GIT_CONFIG_VALUE_0.split(" ").at(-1);
    assert.equal(Buffer.from(basic, "base64").toString(), "oauth2:fixture-token");
    assert.deepEqual(authEnv("/some/path", undefined), {});
});
