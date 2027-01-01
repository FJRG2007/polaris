/**
 * What a run reads and what it uses: actions followed through composite ones and
 * kept by commit, what Polaris cannot give refused by name, and the job file
 * gone from disk once read.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { FILES, engineBoot } from "@/lib/runners/engine/box";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import * as driver from "@/lib/runners/engine/worker-driver.mjs";
import { references, runsHere, tokenPermissions, type RunContext } from "@/lib/runners/engine/plan";

const data = vi.hoisted(() => ({ dir: "" }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: data.dir }) }));

const { collectActions, ActionError } = await import("@/lib/runners/engine/action-store");

beforeAll(() => {
    data.dir = mkdtempSync(join(tmpdir(), "engine-"));
});

/** A repository archive as GitHub sends one. */
function archive(files: Record<string, string>): Buffer {
    const blocks: Buffer[] = [];
    for (const [name, text] of Object.entries(files)) {
        const body = Buffer.from(text);
        const head = Buffer.alloc(512);
        head.write(`repo-abc/${name}`);
        head.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
        head.write("0", 156);
        blocks.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
    return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const composite = (uses: string) => `runs:\n  using: composite\n  steps:\n    - uses: ${uses}\n`;
const node = "runs:\n  using: node20\n  main: index.js\n";
const SHA = "a".repeat(40);
const REPOS: Record<string, Record<string, string>> = {
    "acme/outer": { "action.yml": composite("acme/inner/deep@v2") },
    "acme/inner": { "deep/action.yaml": node },
    "acme/docker": { "action.yml": "runs:\n  using: docker\n  image: Dockerfile\n" }
};

const online = async (repo: string, path: string) =>
    path.startsWith("/commits/") ? new Response(SHA) : new Response(new Uint8Array(archive(REPOS[repo]!)));

const code = async () => {
    const file = join(data.dir, "code.tar.gz");
    writeFileSync(file, archive({ ".github/actions/setup/action.yml": composite("acme/outer@v1") }));
    return file;
};

describe("actions", () => {
    it("follows composite and local ones, each kept by its commit", async () => {
        const found = await collectActions(["./.github/actions/setup"], code, online);
        expect(found.map((action) => [action.key, action.sha])).toEqual([
            ["acme/outer@v1", SHA],
            ["acme/inner@v2", SHA]
        ]);
    });

    it("uses what it kept when GitHub does not answer", async () => {
        const away = async () => new Response(null, { status: 502 });
        const found = await collectActions(["acme/outer@v1"], code, away);
        expect(found).toHaveLength(2);
        await expect(collectActions(["acme/outer@v9"], code, away)).rejects.toThrow("no copy");
    });

    it("refuses by name what cannot run", async () => {
        for (const uses of ["actions/upload-artifact@v4", "actions/cache/restore@v4", "docker://alpine", "acme/docker@v1"]) {
            await expect(collectActions([uses], code, online)).rejects.toBeInstanceOf(ActionError);
        }
    });
});

const push: RunContext = {
    event: "push",
    ref: "refs/heads/main",
    sha: SHA,
    baseRef: null,
    number: null,
    action: null,
    facts: { repository: { default_branch: "main" } }
};

describe("what a workflow reads", () => {
    it("names the secrets, variables and everything Polaris does not have", () => {
        const read = references(
            {
                env: { A: "${{ secrets.NPM }} ${{ secrets['OTHER'] }} ${{ secrets.GITHUB_TOKEN }}" },
                jobs: [
                    {
                        if: "github.actor == 'x' && github.event.ref != 'github.nothing'",
                        run: "echo ${{ vars.REGION }} ${{ github.event.head_commit.message }} ${{ toJSON(secrets) }}"
                    }
                ]
            },
            push,
            "acme/site"
        );
        expect(read.secrets).toEqual(["NPM", "OTHER"]);
        expect(read.vars).toEqual(["REGION"]);
        expect(read.missing.sort()).toEqual(["github.actor", "github.event.head_commit.message", "secrets"]);
    });

    it("takes over Ubuntu images and its own labels, and nothing else", () => {
        expect(runsHere(["ubuntu-latest"], [])).toBe(true);
        expect(runsHere(["self-hosted", "polaris"], ["polaris"])).toBe(true);
        expect(runsHere(["gpu"], ["polaris"])).toBe(false);
    });

    it("asks a token for no more than the workflow names", () => {
        const job = { permissions: { "pull-requests": "write", issues: "none" } } as never;
        expect(tokenPermissions({} as never, job)).toEqual({ metadata: "read", pull_requests: "write" });
        expect(() => tokenPermissions({ permissions: "read-all" } as never, {} as never)).toThrow("name each one");
    });
});

describe("handing a job over", () => {
    it("reads the job once and leaves nothing on disk", () => {
        const root = mkdtempSync(join(tmpdir(), "job-"));
        writeFileSync(join(root, FILES.job), "{}");
        expect(driver.takeJob(root)).toBe("{}");
        expect(existsSync(join(root, FILES.job))).toBe(false);
    });

    it("puts each archive where the worker looks", () => {
        const root = mkdtempSync(join(tmpdir(), "job-"));
        writeFileSync(join(root, "a.tar.gz"), "x");
        driver.placeActions(root, { k: { name: "acme/outer", sha: SHA, file: "a.tar.gz" } });
        expect(existsSync(join(root, FILES.actions, "acme_outer", `${SHA}.tar.gz`))).toBe(true);
    });

    it("agrees with the driver on the names", () => {
        expect(driver.FILES).toEqual(FILES);
        expect(engineBoot()).toContain(FILES.go);
    });
});
