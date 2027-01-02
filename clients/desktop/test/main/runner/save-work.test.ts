import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { saveWork } from "@/main/runner/save-work";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GitOutput, GitReadOptions } from "@/main/runner/workspace";

/** Without git's own variables: run from a git hook they point elsewhere. */
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const AS = ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false"];

/** Real git, as the runner runs it: an argument array and no shell. */
function git(args: string[], options: GitReadOptions): Promise<GitOutput> {
    return new Promise((resolve) => {
        const child = spawn("git", args, { cwd: options.cwd, env: { ...hostEnv, ...options.env }, stdio: ["ignore", "pipe", "ignore"] });
        const chunks: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.once("error", () => resolve({ code: 127, stdout: Buffer.alloc(0), total: 0 }));
        child.once("close", (code) => {
            const stdout = Buffer.concat(chunks);
            resolve({ code: code ?? 1, stdout: stdout.subarray(0, options.maxBytes), total: stdout.length });
        });
    });
}

const request = { branch: "polaris/fix", defaultBranch: "main", message: "Work from the agent session" };

describe("saving a session's work from this computer", () => {
    let root: string;
    let work: string;
    const run = async (cwd: string, ...args: string[]) => {
        const output = await git(args, { cwd, env: {}, maxBytes: 4096 });
        expect(output.code, args.join(" ")).toBe(0);
        return output.stdout.toString("utf8").trim();
    };
    const save = (over: Partial<typeof request> = {}) => saveWork({ workdir: work, env: {} }, { ...request, ...over }, git);

    /** A remote, the shared clone and the session's own worktree of it, as
     *  `planWorkspace` makes them. */
    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), "runner-save-"));
        await run(root, "init", "-q", "--bare", "-b", "main", "remote.git");
        await run(root, "init", "-q", "-b", "main", "seed");
        await writeFile(join(root, "seed", "app.ts"), "one\n");
        await run(join(root, "seed"), "add", "-A");
        await run(join(root, "seed"), ...AS, "commit", "-q", "-m", "first");
        await run(join(root, "seed"), "push", "-q", join(root, "remote.git"), "main");
        await run(root, "clone", "-q", "--no-checkout", "--", join(root, "remote.git"), "clone");
        work = join(root, "session");
        await run(join(root, "clone"), "worktree", "add", "-q", "-B", "polaris/fix", work, "origin/main");
    }, 60_000);

    afterEach(async () => {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });

    it("commits what was left and pushes it, and has nothing more to save after", { timeout: 60_000 }, async () => {
        await writeFile(join(work, "app.ts"), "two\n");
        await writeFile(join(work, "new.ts"), "new\n");
        expect(await save()).toEqual({ kind: "pushed", commits: 1 });
        const remote = join(root, "remote.git");
        expect(await run(remote, "show", "polaris/fix:app.ts")).toBe("two");
        expect(await run(remote, "show", "polaris/fix:new.ts")).toBe("new");
        expect(await run(remote, "log", "-1", "--format=%s", "polaris/fix")).toBe(request.message);
        expect(await save()).toEqual({ kind: "clean" });
    });

    it("says there is nothing when the agent changed nothing", { timeout: 60_000 }, async () => {
        expect(await save()).toEqual({ kind: "clean" });
    });

    it("never pushes to the default branch, however it is learned", { timeout: 60_000 }, async () => {
        await writeFile(join(work, "app.ts"), "two\n");
        expect(await save({ branch: "main" })).toEqual({ kind: "refused", commits: 1 });
        expect(await save({ branch: "main", defaultBranch: "" })).toEqual({ kind: "refused", commits: 1 });
        expect(await run(join(root, "remote.git"), "show", "main:app.ts")).toBe("one");
    });

    it("keeps the work when the branch moved on, or when git cannot get in", { timeout: 60_000 }, async () => {
        const seed = join(root, "seed");
        await writeFile(join(seed, "other.ts"), "other\n");
        await run(seed, "add", "-A");
        await run(seed, ...AS, "commit", "-q", "-m", "someone else");
        await run(seed, "push", "-q", join(root, "remote.git"), "HEAD:refs/heads/polaris/fix");
        await writeFile(join(work, "app.ts"), "two\n");
        expect(await save()).toEqual({ kind: "rejected", commits: 1 });
        await run(work, "remote", "set-url", "origin", join(root, "gone.git"));
        expect(await save()).toEqual({ kind: "noauth", commits: 1 });
        expect(await readFile(join(work, "app.ts"), "utf8")).toBe("two\n");
    });

    it("does not answer for a session this computer does not hold", async () => {
        expect(await saveWork(null, request, git)).toEqual({ kind: "missing" });
    });
});
