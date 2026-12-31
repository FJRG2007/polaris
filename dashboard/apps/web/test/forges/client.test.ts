/**
 * The GitLab and Gitea client, over real HTTP against a server that answers the
 * way each documents.
 */

import type { AddressInfo } from "node:net";
import * as client from "@/lib/forges/client";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

interface Answer {
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
}

let server: Server;
let base = "";
let asked: { url: string; token: string | undefined }[] = [];
let answers: Record<string, Answer> = {};

beforeAll(async () => {
    server = createServer((request, response) => {
        const url = request.url ?? "";
        asked.push({
            url,
            token: (request.headers["private-token"] ?? request.headers.authorization) as string
        });
        const found = answers[url] ?? { status: 404, body: { message: "404" } };
        response.writeHead(found.status ?? 200, found.headers ?? {});
        response.end(typeof found.body === "string" ? found.body : JSON.stringify(found.body ?? {}));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => server.close(done)));
afterEach(() => {
    asked = [];
    answers = {};
});

const gitlab = () => ({ kind: "gitlab", base, token: "glpat-x", allowPrivate: true }) as const;
const gitea = () => ({ kind: "gitea", base, token: "abc", allowPrivate: true }) as const;
const host = () => base.replace("http://", "");

describe("GitLab", () => {
    it("lists every page of the projects the token reaches", async () => {
        const at = (page: number) =>
            `/api/v4/projects?membership=true&min_access_level=20&archived=false&order_by=last_activity_at&per_page=100&page=${page}`;
        const project = (name: string, visibility: string) => ({
            path_with_namespace: name,
            default_branch: "trunk",
            visibility
        });
        answers[at(1)] = { body: [project("g/s/app", "private")], headers: { "x-next-page": "2" } };
        answers[at(2)] = { body: [project("g/site", "public")], headers: { "x-next-page": "" } };
        expect(await client.listRepos(gitlab())).toEqual([
            { fullName: "g/s/app", defaultBranch: "trunk", private: true, url: `${base}/g/s/app`, host: "gitlab" },
            { fullName: "g/site", defaultBranch: "trunk", private: false, url: `${base}/g/site`, host: "gitlab" }
        ]);
        expect(asked.map((one) => one.token)).toEqual(["glpat-x", "glpat-x"]);
    });

    it("reads a branch's commit and what changed since another", async () => {
        answers["/api/v4/projects/g%2Fs%2Fapp/repository/commits/feat%2Fx"] = {
            body: { id: "a".repeat(40), message: "feat: x\n\nbody", author_name: "Ada" }
        };
        answers["/api/v4/projects/g%2Fs%2Fapp/repository/compare?from=old1234&to=new1234"] = {
            body: {
                commits: [{ id: "1" }, { id: "2" }],
                diffs: [
                    { old_path: "a.ts", new_path: "b.ts" },
                    { old_path: "c.ts", new_path: "c.ts" }
                ]
            }
        };
        expect(await client.latestCommit(gitlab(), "g/s/app", "feat/x")).toEqual({
            sha: "a".repeat(40),
            message: "feat: x\n\nbody",
            authorName: "Ada",
            authorAvatarUrl: null
        });
        expect(await client.changedFiles(gitlab(), "g/s/app", "old1234", "new1234")).toEqual([
            "b.ts",
            "a.ts",
            "c.ts"
        ]);
        expect(await client.compareCommits(gitlab(), "g/s/app", "old1234", "new1234")).toEqual({
            aheadBy: 2,
            htmlUrl: `${base}/g/s/app/-/compare/old1234...new1234`
        });
    });

    it("tells a fork's merge request from the project's own", async () => {
        const row = (iid: number, source: number | null) => ({
            iid,
            title: "T",
            source_branch: "b",
            sha: "c".repeat(40),
            source_project_id: source,
            target_project_id: 7,
            created_at: "2026-01-01T00:00:00Z",
            author: { username: "ada", avatar_url: "http://lan/a.png" }
        });
        answers["/api/v4/projects/g%2Fapp/merge_requests?state=opened&per_page=100&page=1"] = {
            body: [row(1, 7), row(2, 9), row(3, null)]
        };
        const pulls = await client.openPulls(gitlab(), "g/app");
        expect(pulls?.map((pull) => pull.headRepo)).toEqual([`${host()}/g/app`, null, null]);
        // An address the page could not show is not offered.
        expect(pulls?.[0]?.authorAvatarUrl).toBeNull();
    });

    it("counts a job allowed to fail as passed", async () => {
        const sha = "d".repeat(40);
        answers[`/api/v4/projects/g%2Fapp/repository/commits/${sha}/statuses?per_page=100&page=1`] = {
            body: [
                { name: "lint", status: "failed", allow_failure: true },
                { name: "test", status: "running", allow_failure: false },
                { name: "build", status: "failed" },
                { name: "deploy", status: "manual" }
            ]
        };
        expect((await client.commitChecks(gitlab(), "g/app", sha)).statuses).toEqual([
            { context: "lint", state: "success" },
            { context: "test", state: "pending" },
            { context: "build", state: "failure" },
            { context: "deploy", state: "success" }
        ]);
    });
});

describe("Gitea and Forgejo", () => {
    it("names the account and lists its repositories", async () => {
        answers["/api/v1/user"] = { body: { id: 3, login: "ada", avatar_url: "https://x.example/a" } };
        answers["/api/v1/user/repos?limit=50&page=1"] = {
            body: [{ full_name: "ada/app", default_branch: "main", private: false, internal: true }]
        };
        expect(await client.readAccount(gitea())).toEqual({
            id: "3",
            login: "ada",
            avatarUrl: "https://x.example/a"
        });
        expect(await client.listRepos(gitea())).toEqual([
            { fullName: "ada/app", defaultBranch: "main", private: true, url: `${base}/ada/app`, host: "gitea" }
        ]);
        expect(asked[0]?.token).toBe("token abc");
    });

    it("asks for the default branch's commit without naming a branch", async () => {
        const at = "/api/v1/repos/ada/app/commits?limit=1&stat=false&verification=false&files=false";
        answers[at] = {
            body: [{ sha: "e".repeat(40), commit: { message: "m", author: { name: "Ada" } }, author: null }]
        };
        expect((await client.latestCommit(gitea(), "ada/app", "HEAD"))?.authorName).toBe("Ada");
    });

    it("does not call a list of changed files whole when commits are missing from it", async () => {
        const at = "/api/v1/repos/ada/app/compare/a...b";
        const one = { files: [{ filename: "x.ts" }] };
        answers[at] = { body: { total_commits: 1, commits: [one] } };
        expect(await client.changedFiles(gitea(), "ada/app", "a", "b")).toEqual(["x.ts"]);
        answers[at] = { body: { total_commits: 2, commits: [one] } };
        expect(await client.changedFiles(gitea(), "ada/app", "a", "b")).toEqual([]);
        answers[at] = { body: { total_commits: 1, commits: [{}] } };
        expect(await client.changedFiles(gitea(), "ada/app", "a", "b")).toEqual([]);
    });

    it("reads the tree and a file of a branch", async () => {
        const tree = "/api/v1/repos/ada/app/git/trees/main?recursive=true&per_page=1000";
        answers[`${tree}&page=1`] = {
            body: { tree: [{ path: "Dockerfile", type: "blob" }], truncated: true }
        };
        answers[`${tree}&page=2`] = {
            body: { tree: [{ path: "src", type: "tree" }, { path: "lib", type: "commit" }] }
        };
        answers["/api/v1/repos/ada/app/raw/src/a%20b.txt?ref=main"] = { body: "hello" };
        const reader = client.forgeReader(gitea(), "ada/app", "main");
        expect([...(await reader.tree())]).toEqual([["Dockerfile", "blob"], ["src", "tree"]]);
        expect(await reader.text("src/a b.txt")).toBe("hello");
        expect(await reader.text("missing")).toBeUndefined();
    });
});

describe("a server that does not answer as asked", () => {
    it("follows a move on the same server and nowhere else", async () => {
        const moved = "/api/v4/projects/g%2Fold";
        answers[moved] = { status: 301, headers: { location: `${base}/api/v4/projects/12` } };
        answers["/api/v4/projects/12"] = { body: { path_with_namespace: "g/new", visibility: "public" } };
        expect((await client.readRepo(gitlab(), "g/old"))?.fullName).toBe("g/new");

        asked = [];
        answers[moved] = {
            status: 302,
            headers: { location: `${base.replace("127.0.0.1", "localhost")}/api/v4/projects/12` }
        };
        await expect(client.readRepo(gitlab(), "g/old")).rejects.toThrow(/somewhere else/);
        expect(asked).toHaveLength(1);
    });

    it("tells out of reach from a refused token, and never names the token", async () => {
        expect(await client.readRepo(gitlab(), "g/none")).toBeNull();
        answers["/api/v4/projects/g%2Fbusy"] = { status: 403 };
        await expect(client.readRepo(gitlab(), "g/busy")).rejects.toMatchObject({ status: 403 });
        answers["/api/v4/projects/g%2Fapp"] = { status: 401 };
        const refused = await client.readRepo(gitlab(), "g/app").catch((error: unknown) => error);
        expect(refused).toMatchObject({ status: 401 });
        expect(String(refused)).not.toContain("glpat");
    });

    it("gives up on something that is not one", async () => {
        answers["/api/v1/user"] = { body: "<html>hello</html>" };
        await expect(client.readAccount(gitea())).rejects.toThrow(/could not be read/);
        answers["/api/v1/user"] = { body: { id: 1 } };
        await expect(client.readAccount(gitea())).rejects.toThrow(/could not be read/);
    });

    it("does not reach a private network for somebody who may not", async () => {
        const closed = await client
            .readAccount({ ...gitea(), allowPrivate: false })
            .catch((error: unknown) => error);
        expect(closed).toMatchObject({ refusedAddress: true, status: null });
        expect(asked).toEqual([]);
    });
});
