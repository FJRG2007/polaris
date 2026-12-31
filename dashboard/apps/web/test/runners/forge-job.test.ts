/**
 * The script a forge run executes, run for real by `sh` against a local
 * repository, with the download and act themselves stood in for.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it, vi } from "vitest";
import { jobScript, runResult } from "@/lib/forges/job-script";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

vi.mock("@polaris/deploy", () => ({
    quoteArg: (value: string) => `'${value.replace(/'/g, "'\\''")}'`
}));

const posix = (path: string): string => path.replace(/\\/g, "/");
const root = posix(mkdtempSync(join(tmpdir(), "forge-job-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (...args: string[]): string =>
    execFileSync("git", ["-C", `${root}/origin`, ...args], { windowsHide: true }).toString().trim();

mkdirSync(`${root}/origin`);
git("init", "-q");
git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x");
git("branch", "-M", "main");
const sha = git("rev-parse", "HEAD");

/** Run one script with `act` doing what `body` says. */
function run(name: string, body: string): { log: string; home: string } {
    const home = `${root}/${name}`;
    const stubs = `${home}/stubs`;
    mkdirSync(stubs, { recursive: true });
    const stub = (file: string, text: string): void =>
        writeFileSync(`${stubs}/${file}`, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    stub("uname", "echo x86_64");
    stub("curl", "exit 0");
    stub("sha256sum", "exit 0");
    writeFileSync(`${home}/act`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // `tar ... -C <dir> act` puts the stand-in where the real binary would be.
    stub("tar", `cp "$HOME/act" "$4/act" && chmod +x "$4/act"`);
    writeFileSync(
        `${home}/job.sh`,
        jobScript({
            cloneUrl: `${root}/origin`,
            fetchRef: "refs/heads/main",
            sha,
            event: "push",
            eventPayload: { ref: "refs/heads/main" },
            defaultBranch: "main",
            workflow: "ci.yml",
            labels: ["polaris"],
            secretNames: ["API_KEY"],
            marker: "m4rk"
        })
    );
    const log = execFileSync(
        "sh",
        ["-c", 'PATH="$(cd "$1" && pwd):$PATH" exec sh "$2"', "_", stubs, `${home}/job.sh`],
        { env: { ...process.env, HOME: home, POLARIS_CLONE_AUTH: "c2VjcmV0", API_KEY: "k" } }
    ).toString();
    return { log, home };
}

describe("forge job script", () => {
    it("fetches the commit and runs act without the clone credential", () => {
        const { log, home } = run(
            "ok",
            'echo "args=$*"; echo "auth=[${POLARIS_CLONE_AUTH:-}${GIT_CONFIG_VALUE_0:-}]"'
        );
        expect(log).toContain("args=push -P ubuntu-latest=-self-hosted");
        expect(log).toContain("-P polaris=-self-hosted -W .github/workflows/ci.yml -s API_KEY");
        expect(log).toContain("auth=[]");
        expect(runResult(log, "m4rk")).toBe("success");
        expect(existsSync(`${home}/job.sh`)).toBe(false);
    }, 30_000);

    it("fails when act fails, when nothing ran, and on a forged result", () => {
        expect(runResult(run("bad", "exit 1").log, "m4rk")).toBe("failed");
        const none = run("none", 'echo "Error: Could not find any stages"').log;
        expect(runResult(none, "m4rk")).toBe("failed");
        const forged = run("forged", 'echo "polaris-run-result=success guess"; exit 1').log;
        expect(runResult(forged, "m4rk")).toBe("failed");
    }, 60_000);
});
