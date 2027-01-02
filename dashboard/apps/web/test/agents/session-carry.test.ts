import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import * as carry from "@/lib/agents/session-carry-scripts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const home = mkdtempSync(join(tmpdir(), "session-carry-"));
const at = home.replace(/\\/g, "/");
afterAll(() => rmSync(home, { recursive: true, force: true }));

const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_COMMITTER_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_EMAIL: "test@example.invalid"
};
const sh = (script: string) => execFileSync("sh", ["-s"], { windowsHide: true, input: script, env }).toString("utf8");
const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", join(home, dir), ...args], { windowsHide: true, env })
        .toString("utf8")
        .trim();
const put = (dir: string, name: string, text: string) => writeFileSync(join(home, dir, name), text);
const read = (dir: string, name: string) => readFileSync(join(home, dir, name), "utf8");

/** An origin, and a parent and a child cloned from it the way a session is. */
function repositories(name: string): { parent: string; child: string; pack: string } {
    const origin = `${name}-origin`;
    const parent = `${name}-parent`;
    const child = `${name}-child`;
    sh(`git init -q -b main "${at}/${origin}"`);
    git(origin, "config", "uploadpack.allowReachableSHA1InWant", "true");
    put(origin, "kept.txt", "one\n");
    put(origin, ".gitignore", "ignored.txt\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "first");
    for (const dir of [parent, child])
        sh(`git clone -q --depth 50 "file://${at}/${origin}" "${at}/${dir}"`);
    return { parent, child, pack: `${at}/${name}.tar` };
}

const said = (output: string) => carry.carrySaid(output)?.word;
const pack = (dir: string, out: string, limit?: number) =>
    said(sh(carry.packScript(`${at}/${dir}`, out, limit)));
const apply = (dir: string, out: string) => said(sh(carry.applyScript(`${at}/${dir}`, out)));

describe("carrying a session's unpushed work", () => {
    it("says there is nothing when everything is on the remote", () => {
        const repo = repositories("clean");
        expect(pack(repo.parent, repo.pack)).toBe("none");
        expect(existsSync(repo.pack)).toBe(false);
    });

    it("takes commits, staged, unstaged and new files, and leaves the rest", () => {
        const repo = repositories("work");
        put(repo.parent, "committed.txt", "done\n");
        git(repo.parent, "add", "committed.txt");
        git(repo.parent, "commit", "-q", "-m", "local only");
        put(repo.parent, "staged.txt", "staged\n");
        git(repo.parent, "add", "staged.txt");
        put(repo.parent, "kept.txt", "one\ntwo\n");
        put(repo.parent, "new file.txt", "new\n");
        put(repo.parent, "ignored.txt", "secret\n");
        put(repo.parent, ".mcp.json", '{"Authorization":"Bearer token"}\n');

        expect(pack(repo.parent, repo.pack)).toBe("packed");
        expect(apply(repo.child, repo.pack)).toBe("applied");

        expect(git(repo.child, "rev-parse", "HEAD")).toBe(git(repo.parent, "rev-parse", "HEAD"));
        expect(git(repo.child, "diff", "--cached", "--name-only")).toBe("staged.txt");
        expect(read(repo.child, "kept.txt")).toBe("one\ntwo\n");
        expect(read(repo.child, "new file.txt")).toBe("new\n");
        expect(existsSync(join(home, repo.child, "ignored.txt"))).toBe(false);
        expect(existsSync(join(home, repo.child, ".mcp.json"))).toBe(false);
        expect(existsSync(repo.pack)).toBe(false);
    });

    it("refuses work past the limit", () => {
        const repo = repositories("large");
        put(repo.parent, "large.bin", "x".repeat(5000));
        expect(pack(repo.parent, repo.pack, 1000)).toBe("toolarge");
    });

    it("leaves a checkout that already has its own commits alone", () => {
        const repo = repositories("busy");
        put(repo.parent, "a.txt", "a\n");
        expect(pack(repo.parent, repo.pack)).toBe("packed");
        put(repo.child, "b.txt", "b\n");
        git(repo.child, "add", "b.txt");
        git(repo.child, "commit", "-q", "-m", "its own");
        expect(apply(repo.child, repo.pack)).toBe("busy");
        expect(existsSync(join(home, repo.child, "a.txt"))).toBe(false);
    });

    it("stays on what was pushed when the changes do not apply", () => {
        const repo = repositories("conflict");
        put(repo.parent, "kept.txt", "parent\n");
        expect(pack(repo.parent, repo.pack)).toBe("packed");
        // The pack's commit is replaced by one whose file no longer matches.
        put(repo.child, "kept.txt", "other\n");
        git(repo.child, "add", "kept.txt");
        git(repo.child, "commit", "-q", "-m", "moved on");
        git(repo.child, "push", "-q", "origin", "HEAD:refs/heads/other");
        // A shallow clone follows one branch, so the push alone leaves no trace here.
        git(repo.child, "update-ref", "refs/remotes/origin/other", "HEAD");
        const moved = git(repo.child, "rev-parse", "HEAD");
        const folder = `${at}/conflict-open`;
        sh(
            `mkdir "${folder}" && tar -xf "${repo.pack}" -C "${folder}" && echo ${moved} > "${folder}/head" && : > "${folder}/needs" && tar -cf "${repo.pack}" -C "${folder}" .`
        );
        expect(apply(repo.child, repo.pack)).toBe("conflict");
        expect(git(repo.child, "rev-parse", "HEAD")).toBe(moved);
        expect(read(repo.child, "kept.txt")).toBe("other\n");
    });
});
