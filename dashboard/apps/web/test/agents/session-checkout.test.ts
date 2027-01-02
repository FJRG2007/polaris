/** Working on a checkout by hand, against real git in a folder of its own. */

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const place = vi.hoisted(() => ({ workdir: "", push: null as string | null }));
vi.mock("@/lib/agents/session-review", () => ({
    machineOf: async () => ({ workdir: place.workdir, hasMachine: true }),
    sessionPushSetting: async () => place.push
}));
vi.mock("@/lib/agents/session-machine", () => ({
    writeFile: async (_id: string, file: string, body: ReadableStream | null) => {
        const bytes = Buffer.from(await new Response(body).arrayBuffer());
        fs.writeFileSync(path.join(place.workdir, file), bytes);
    }
}));
vi.mock("@/lib/agents/session-live", () => ({ touchSession: vi.fn() }));
vi.mock("@/lib/agents/session-files", async () => ({
    checkoutPath: (raw: string) => {
        const at = raw.trim().replace(/^\.\/+/, "");
        return !at ||
            at.startsWith("/") ||
            at.split("/").some((part) => part === ".." || part === "")
            ? null
            : at;
    }
}));
vi.mock("@/lib/agents/session-runtime", () => ({
    runInSession: async (_id: string, script: string) => {
        const ran = spawnSync("sh", ["-s"], { input: script, encoding: "utf8" });
        return { code: ran.status ?? 1, output: ran.stdout };
    }
}));

import * as checkout from "@/lib/agents/session-checkout";
import { parseStatus } from "@/lib/agents/checkout-status";
import { pathspecs } from "@/lib/agents/checkout-search";

/** Starting a shell and git takes many seconds on a busy Windows machine. */
const SLOW = 240_000;
const session = { id: "s1", state: "idle", place: "local" } as never;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "checkout-"));
const repo = path.join(root, "work").replaceAll("\\", "/");
const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const at = (name: string) => path.join(repo, name);
const read = (name: string) => fs.readFileSync(at(name), "utf8");
const status = async () => {
    const answer = await checkout.sessionGitStatus(session);
    if (!answer.ok) throw new Error(answer.problem);
    return answer.status;
};

beforeAll(() => {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(root, "far")]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    for (const [key, value] of [
        ["user.name", "Example"],
        ["user.email", "example@example.com"],
        ["core.autocrlf", "false"],
        ["commit.gpgsign", "false"]
    ])
        git("config", key!, value!);
    git("remote", "add", "origin", path.join(root, "far").replaceAll("\\", "/"));
    fs.writeFileSync(at("a.ts"), "one\n");
    fs.writeFileSync(at("b.ts"), "two\n");
    git("add", "-A");
    git("commit", "-qm", "first");
    place.workdir = repo;
}, SLOW);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("a file saved from the editor", () => {
    it(
        "is written when nobody touched it since, and refused when the agent did",
        async () => {
            const opened = await checkout.fileVersion(session, "a.ts");
            const text = 'it\'s $HOME `pwd` "é" \\n\r\nno newline at the end';
            const saved = await checkout.writeSessionFile(session, {
                path: "a.ts",
                text,
                version: opened!,
                force: false
            });
            expect(saved).toMatchObject({ ok: true });
            expect(read("a.ts")).toBe(text);

            fs.writeFileSync(at("a.ts"), "the agent's\n");
            const stale = saved.ok ? saved.version : "";
            const refused = await checkout.writeSessionFile(session, {
                path: "a.ts",
                text: "mine",
                version: stale,
                force: false
            });
            expect(refused).toMatchObject({ ok: false, problem: "changed" });
            expect(read("a.ts")).toBe("the agent's\n");
            expect(
                await checkout.writeSessionFile(session, {
                    path: "a.ts",
                    text: "mine",
                    version: stale,
                    force: true
                })
            ).toMatchObject({ ok: true });
            expect(read("a.ts")).toBe("mine");
            expect(fs.readdirSync(repo).filter((name) => name.includes("polaris"))).toEqual([]);
        },
        SLOW
    );

    it(
        "is formatted by the repository's own formatter, and saved as typed without one",
        async () => {
            const save = async (text: string, format = true) => {
                const file = { path: "web/src/c.ts", text, version: "-", force: true, format };
                const answer = await checkout.writeSessionFile(session, file);
                return [answer.ok && answer.formatted, read("web/src/c.ts")];
            };
            expect(await save("x   = 1\n")).toEqual([false, "x   = 1\n"]);
            const bin = at("web/node_modules/.bin");
            fs.mkdirSync(bin, { recursive: true });
            // Squeezes spaces, and refuses what does not parse.
            const tool = [
                "#!/bin/sh",
                '[ "$1" = --find-config-path ] && { [ -f .prettierrc ]; exit; }',
                '[ "$2" = src/c.ts ] || exit 1',
                'text=$(cat); case $text in *BAD*) echo "half"; exit 2;; esac',
                'printf "%s\\n" "$text" | sed "s/  */ /g"'
            ];
            fs.writeFileSync(path.join(bin, "prettier"), tool.join("\n"), { mode: 0o755 });
            // Installed, but this repository never set it up.
            expect(await save("x   = 2\n")).toEqual([false, "x   = 2\n"]);
            fs.writeFileSync(at("web/.prettierrc"), "{}");
            expect(await save("x   = 3\n")).toEqual([true, "x = 3\n"]);
            expect(await save("x   = 4\n", false)).toEqual([false, "x   = 4\n"]);
            expect(await save("BAD   5\n")).toEqual([false, "BAD   5\n"]);
            expect(fs.readdirSync(at("web/src"))).toEqual(["c.ts"]);
            fs.rmSync(at("web"), { recursive: true });
        },
        SLOW
    );

    it("never leaves the checkout, nor touches git's own folder", async () => {
        for (const name of [
            "../out",
            "/etc/passwd",
            ".git/config",
            "src/.GIT/hooks/x",
            "-rf",
            "a//b"
        ])
            expect(
                await checkout.writeSessionFile(session, {
                    path: name,
                    text: "",
                    version: "-",
                    force: true
                })
            ).toEqual({ ok: false, problem: "path" });
    });
});

describe("what the list of files leaves out", () => {
    it(
        "names ignored files and linked folders, and opens one that stays in the checkout",
        async () => {
            const put = (name: string) => {
                fs.mkdirSync(path.dirname(at(name)), { recursive: true });
                fs.writeFileSync(at(name), "x");
            };
            put("lab/.env");
            put("lab/deps/left/index.js");
            put("lab/código.ts");
            fs.writeFileSync(at("lab/.gitignore"), ".env\ndeps\n");
            // Windows needs a right of its own to make a link.
            const linked = process.platform !== "win32";
            if (linked) {
                fs.symlinkSync("deps/left", at("lab/inner"));
                fs.symlinkSync(root, at("lab/outer"));
            }
            try {
                const top = await checkout.sessionUnlisted(session, "");
                if (!top.ok) throw new Error(top.problem);
                expect([...top.ignored].sort()).toEqual(["lab/.env", "lab/deps/"]);
                expect([...top.links].sort()).toEqual(linked ? ["lab/inner/", "lab/outer/"] : []);
                expect(await checkout.sessionUnlisted(session, "lab/deps")).toMatchObject({
                    ignored: ["lab/deps/left/"]
                });
                expect(await checkout.sessionUnlisted(session, "lab/none")).toMatchObject({
                    problem: "gone"
                });
                expect(await checkout.sessionUnlisted(session, "../far")).toMatchObject({
                    problem: "path"
                });
                if (!linked) return;
                expect(await checkout.sessionUnlisted(session, "lab/inner")).toMatchObject({
                    ignored: ["lab/inner/index.js"]
                });
                expect(await checkout.sessionUnlisted(session, "lab/outer")).toMatchObject({
                    problem: "outside"
                });
            } finally {
                fs.rmSync(at("lab"), { recursive: true });
            }
        },
        SLOW
    );
});

describe("files moved about", () => {
    it(
        "makes, copies, moves and deletes, and never over something there",
        async () => {
            const make = (name: string) =>
                checkout.writeSessionFile(session, {
                    path: name,
                    text: "",
                    version: "-",
                    force: false
                });
            expect(await make("src/new file.ts")).toMatchObject({ ok: true });
            expect(await make("b.ts")).toMatchObject({ ok: false, problem: "changed" });
            const move = (from: string, to: string, copy = false) =>
                checkout.moveSessionPath(session, { from, to, copy });
            expect(await move("src/new file.ts", "b.ts")).toEqual({ ok: false, problem: "exists" });
            expect(await move("src", "src/deep")).toEqual({ ok: false, problem: "inside" });
            expect(await move("src", "lib", true)).toEqual({ ok: true });
            expect(await move("lib/new file.ts", "lib/other.ts")).toEqual({ ok: true });
            expect(fs.readdirSync(at("lib"))).toEqual(["other.ts"]);
            expect(await checkout.deleteSessionPaths(session, ["src", "lib"])).toEqual({
                ok: true
            });
            expect(fs.existsSync(at("src")) || fs.existsSync(at("lib"))).toBe(false);
        },
        SLOW
    );
});

describe("git by hand", () => {
    it(
        "goes from a changed file to a pushed commit",
        async () => {
            git("checkout", "-q", "--", ".");
            fs.writeFileSync(at("a.ts"), "changed\n");
            fs.writeFileSync(at("new é.ts"), "new\n");
            fs.rmSync(at("b.ts"));
            expect(await status()).toMatchObject({
                branch: "main",
                upstream: null,
                hasRemote: true,
                doing: null,
                staged: [],
                changed: [
                    { path: "a.ts", code: "modified" },
                    { path: "b.ts", code: "deleted" }
                ],
                untracked: ["new é.ts"],
                truncated: false
            });
            expect(
                await checkout.commitSession(session, { message: "x", all: false, amend: false })
            ).toEqual({
                ok: false,
                problem: "nothing"
            });
            const paths = (step: "stage" | "unstage" | "discard", ...names: string[]) =>
                checkout.gitPaths(session, { step, paths: names });
            expect(await paths("stage", "a.ts", "new é.ts")).toEqual({ ok: true });
            expect(await paths("unstage", "new é.ts")).toEqual({ ok: true });
            expect(await paths("discard", "b.ts", "new é.ts")).toEqual({ ok: true });
            expect(await status()).toMatchObject({
                staged: [{ path: "a.ts", code: "modified" }],
                changed: [],
                untracked: []
            });
            const message = 'Say it\'s "done"\n\nWith $HOME in it';
            expect(
                await checkout.commitSession(session, { message, all: false, amend: false })
            ).toMatchObject({ ok: true });
            expect(git("log", "-1", "--format=%B")).toBe(message);
            expect(await checkout.syncSession(session, "push")).toEqual({ ok: true });
            expect(await status()).toMatchObject({
                upstream: "origin/main",
                ahead: 0,
                behind: 0,
                staged: []
            });
        },
        SLOW
    );

    it(
        "keeps to the repository's push setting, and off its default branch",
        async () => {
            const far = (branch: string) =>
                spawnSync("git", ["-C", path.join(root, "far"), "rev-parse", branch], {
                    encoding: "utf8"
                }).stdout.trim();
            const before = far("main");
            fs.writeFileSync(at("a.ts"), "for review\n");
            git("commit", "-qam", "for review");
            try {
                place.push = "disabled";
                expect(await checkout.syncSession(session, "push")).toEqual({
                    ok: false,
                    problem: "readOnly"
                });
                place.push = "enabled";
                expect(await checkout.syncSession(session, "push")).toMatchObject({
                    ok: false,
                    problem: "protected"
                });
                expect(far("main")).toBe(before);
                git("checkout", "-qb", "feature");
                expect(await checkout.syncSession(session, "push")).toEqual({ ok: true });
                expect(far("feature")).toBe(git("rev-parse", "HEAD"));
            } finally {
                place.push = null;
                git("checkout", "-q", "main");
                git("reset", "-q", "--hard", "origin/main");
            }
        },
        SLOW
    );
});

describe("searching every file", () => {
    const look = async (text: string, more: object = {}) => {
        const answer = await checkout.searchSession(session, {
            text,
            where: "",
            matchCase: false,
            word: false,
            regexp: false,
            ...more
        });
        if (!answer.ok) return answer.problem;
        return answer.files.flatMap(({ path: file, lines }) =>
            lines.map(
                ({ line, before, match, after }) => `${file}:${line}:${before}[${match}]${after}`
            )
        );
    };
    it(
        "finds the text as asked, in tracked and new files",
        async () => {
            fs.mkdirSync(at("deep/in side"), { recursive: true });
            fs.writeFileSync(at("deep/in side/é.ts"), "ñandú it's $HOME\nneedles\n");
            fs.writeFileSync(at("deep/c.md"), "Needle\r\n");
            fs.writeFileSync(at("many.txt"), "flood\n".repeat(500));
            expect(await look("it's $HOME")).toEqual(["deep/in side/é.ts:1:ñandú [it's $HOME]"]);
            expect(await look("needle")).toEqual([
                "deep/c.md:1:[Needle]",
                "deep/in side/é.ts:2:[needle]s"
            ]);
            expect(await look("needle", { matchCase: true })).toEqual([
                "deep/in side/é.ts:2:[needle]s"
            ]);
            expect(await look("needle", { word: true })).toEqual(["deep/c.md:1:[Needle]"]);
            expect(await look("ne+dle.?$", { regexp: true, where: "*.ts" })).toEqual([
                "deep/in side/é.ts:2:[needles]"
            ]);
            expect(await look("needle", { where: "!in side" })).toEqual(["deep/c.md:1:[Needle]"]);
            expect(await look("needle", { where: "deep/in side/" })).toEqual([
                "deep/in side/é.ts:2:[needle]s"
            ]);
            expect(await look("-e nothing like it")).toEqual([]);
            expect(await look("(", { regexp: true })).toBe("pattern");
            expect(await look("flood")).toHaveLength(200);
        },
        SLOW
    );
    it(
        "does not hang on a pattern that backtracks without end",
        async () => {
            fs.writeFileSync(at("long.txt"), `${"a".repeat(3000)}!\n`);
            const started = Date.now();
            const found = await look("(a+)+$|!$", { regexp: true, where: "long.txt" });
            expect(found).toHaveLength(1);
            expect(Date.now() - started).toBeLessThan(60_000);
        },
        SLOW
    );
    it("reads the files typed by hand", () => {
        expect(pathspecs(" src/, *.ts ,!*.test.ts, ,!")).toEqual([
            ":(glob)**/src/**",
            ":(glob)**/*.ts",
            ":(glob,exclude)**/*.test.ts"
        ]);
        expect(pathspecs("!dist")).toEqual([".", ":(glob,exclude)**/dist/**"]);
    });
});

describe("git's status", () => {
    const about = { doing: "merge", hasRemote: true, total: 5 };
    it("reads renames, conflicts and names with spaces", () => {
        const hash = "0".repeat(40);
        const output = [
            "# branch.head (detached)",
            "# branch.ab +2 -3",
            `2 R. N... 100644 100644 100644 ${hash} ${hash} R100 new name.ts`,
            "old name.ts",
            `u UD N... 100644 100644 000000 100644 ${hash} ${hash} ${hash} both of us.ts`,
            "? half a na"
        ].join("\0");
        expect(parseStatus(output, about)).toMatchObject({
            branch: null,
            ahead: 2,
            behind: 3,
            doing: "merge",
            staged: [{ path: "new name.ts", from: "old name.ts", code: "renamed" }],
            conflicts: [{ path: "both of us.ts", code: "deletedByThem" }],
            untracked: [],
            truncated: false
        });
        expect(parseStatus(output, { ...about, total: 9 }).truncated).toBe(true);
    });
});

describe("the diff a commit message is written from", () => {
    it(
        "holds new and changed files, leaves secrets out, and stages nothing",
        async () => {
            fs.writeFileSync(at("fresh.ts"), "brand new\n");
            fs.writeFileSync(at(".env"), "TOKEN=example-secret\n");
            const before = git("status", "--porcelain");
            const all = await checkout.sessionDiff(session, { all: true, amend: false });
            expect(all.ok && all.diff).toContain("brand new");
            // The repository's own wording goes along, for the message to match.
            expect(all.ok && all.diff.split("\n")[1]).toBe(git("log", "-1", "--format=%s"));
            expect(all.ok && all.diff).not.toContain("example-secret");
            expect(git("status", "--porcelain")).toBe(before);
            fs.rmSync(at("fresh.ts"));
            fs.rmSync(at(".env"));
        },
        SLOW
    );
});

describe("the diff a pull request is written from", () => {
    it(
        "holds the branch's commits and what is not committed yet, against where it left the base",
        async () => {
            const base = git("rev-parse", "--abbrev-ref", "HEAD");
            const input = { all: true, amend: false, against: base };
            // What the tests before this one left changed.
            git("add", "-A");
            git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "before");
            // Compared with the branch as the remote has it, which now has it all.
            const remote = `refs/remotes/origin/${base}`;
            const had = git("rev-parse", remote);
            git("update-ref", remote, "HEAD");
            expect(await checkout.sessionDiff(session, input)).toEqual({
                ok: false,
                problem: "nothing"
            });
            git("switch", "-qc", "feature/words");
            fs.writeFileSync(at("committed.ts"), "committed line\n");
            git("add", "-A");
            git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "one");
            fs.writeFileSync(at("loose.ts"), "loose line\n");
            const read = await checkout.sessionDiff(session, input);
            expect(read.ok && read.diff).toContain("committed line");
            expect(read.ok && read.diff).toContain("loose line");
            const missing = { ...input, against: "no/such'branch" };
            expect(await checkout.sessionDiff(session, missing)).toEqual({
                ok: false,
                problem: "failed"
            });
            fs.rmSync(at("loose.ts"));
            git("switch", "-q", base);
            git("branch", "-qD", "feature/words");
            git("update-ref", remote, had);
        },
        SLOW
    );
});

describe("a file uploaded from the reader's device", () => {
    it(
        "is written as it is, and replaces only when asked",
        async () => {
            const send = (text: string, replace: boolean, to = "up.bin") =>
                checkout.uploadToSession(
                    session,
                    { path: to, replace },
                    new Response(text).body,
                    text.length
                );
            expect(await send("one", false)).toEqual({ ok: true });
            expect(await send("two", false)).toEqual({ ok: false, problem: "exists" });
            expect(read("up.bin")).toBe("one");
            expect(await send("two", true)).toEqual({ ok: true });
            expect(read("up.bin")).toBe("two");
            expect(await send("x", true, ".git/config")).toEqual({ ok: false, problem: "path" });
            fs.rmSync(at("up.bin"));
        },
        SLOW
    );
});

describe("switching the branch of a session", () => {
    it(
        "creates, lists and comes back, and is refused where changes would be lost",
        async () => {
            const go = (name: string, create = false) =>
                checkout.switchSessionBranch(session, { name, create });
            git("checkout", "-q", "--", ".");
            expect(await go("side", true)).toEqual({ ok: true });
            expect(await go("side", true)).toEqual({ ok: false, problem: "exists" });
            expect(await go("bad..name", true)).toEqual({ ok: false, problem: "badBranch" });
            fs.writeFileSync(at("a.ts"), "on side\n");
            git("commit", "-qam", "side");
            expect(await go("main")).toEqual({ ok: true });
            fs.writeFileSync(at("a.ts"), "not committed\n");
            expect(await go("side")).toEqual({ ok: false, problem: "dirty" });
            expect(read("a.ts")).toBe("not committed\n");
            const listed = await checkout.sessionBranches(session);
            expect(listed.ok && listed.current).toBe("main");
            expect(listed.ok && listed.branches).toContain("side");
            git("checkout", "-q", "--", ".");
        },
        SLOW
    );
});

describe("the history of a checkout", () => {
    it(
        "lists the branches' commits and shows what one changed",
        async () => {
            const page = await checkout.sessionHistory(session, 0);
            expect(page.ok && page.commits.map((commit) => commit.subject)).toContain("side");
            const side = page.ok ? page.commits.find((commit) => commit.subject === "side") : null;
            const shown = await checkout.sessionCommit(session, side!.hash);
            expect(shown.ok && shown.text).toContain("+on side");
            expect(await checkout.sessionCommit(session, "0000000")).toEqual({
                ok: false,
                problem: "gone"
            });
        },
        SLOW
    );
});

describe("a merge left halfway", () => {
    it(
        "is not continued with conflicts in it, and is undone by aborting",
        async () => {
            git("checkout", "-q", "main");
            fs.writeFileSync(at("a.ts"), "on main\n");
            git("commit", "-qam", "main side");
            expect(() => git("merge", "side")).toThrow();
            expect(await checkout.halfwaySession(session, "continue")).toEqual({
                ok: false,
                problem: "conflicts"
            });
            expect(await checkout.halfwaySession(session, "abort")).toEqual({
                ok: true,
                paused: false
            });
            expect(read("a.ts")).toBe("on main\n");
        },
        SLOW
    );
});

describe("the base branch moving on", () => {
    it(
        "is counted, brought in, and taken out again while nothing followed it",
        async () => {
            git("add", "-A");
            git("commit", "-qm", "as it is", "--allow-empty");
            git("checkout", "-qB", "main");
            git("push", "-qf", "origin", "main");
            git("checkout", "-qb", "work");
            const other = path.join(root, "other").replaceAll("\\", "/");
            execFileSync("git", ["clone", "-q", path.join(root, "far"), other]);
            const run = (...args: string[]) =>
                execFileSync("git", ["-C", other, ...args], { encoding: "utf8" });
            fs.writeFileSync(path.join(other, "c.ts"), "three\n");
            run("add", "-A");
            run("-c", "user.name=Other", "-c", "user.email=o@example.com", "commit", "-qm", "more");
            run("push", "-q", "origin", "main");
            git("fetch", "-q", "origin");
            const on = { ...(session as object), baseRef: "main" } as never;
            const read = await checkout.sessionGitStatus(on);
            expect(read).toMatchObject({ status: { base: { name: "main", behind: 1 } } });

            const brought = await checkout.bringSession(on, "update");
            expect(brought).toMatchObject({ ok: true });
            if (!brought.ok || !brought.merged) throw new Error("nothing was merged");
            expect(fs.existsSync(at("c.ts"))).toBe(true);
            const { from, to } = brought.merged;
            expect(await checkout.unbringSession(on, from, to)).toMatchObject({ ok: true });
            expect(fs.existsSync(at("c.ts"))).toBe(false);
            expect(await checkout.unbringSession(on, from, to)).toMatchObject({
                ok: false,
                problem: "behind"
            });
        },
        SLOW
    );
});
