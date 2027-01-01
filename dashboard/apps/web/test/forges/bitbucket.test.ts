/**
 * Bitbucket Cloud through the same questions the other servers are asked. What
 * stands in is the network; the answers have the shapes its API gives.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let answers: Record<string, unknown> = {};
let asked: { url: string; authorization: string | undefined }[] = [];
vi.mock("@/lib/safe-fetch", async (original) => ({
    ...(await original<typeof import("@/lib/safe-fetch")>()),
    configuredRequest: async (url: string, init: { headers: Record<string, string> }) => {
        asked.push({ url, authorization: init.headers.Authorization });
        const found = answers[url.replace("https://api.bitbucket.org/2.0", "")];
        if (found === undefined) return new Response("{}", { status: 404 });
        if (found instanceof Response) return found;
        return new Response(typeof found === "string" ? found : JSON.stringify(found));
    }
}));

const client = await import("@/lib/forges/client");
const forge = {
    kind: "bitbucket",
    base: "https://bitbucket.org",
    token: "tok",
    allowPrivate: false
} as const;
const API = "https://api.bitbucket.org/2.0";
const SHA = "0f2c3988391fc062557b29a86feb02928872a3d7";
const commit = {
    hash: SHA,
    message: "Fix it",
    author: { raw: "Ada L <ada@example.com>", user: { display_name: "Ada", links: { avatar: { href: "https://a.example/a.png" } } } }
};

beforeEach(() => {
    answers = {};
    asked = [];
});

describe("Bitbucket", () => {
    it("names the account by its id, with the token as a bearer", async () => {
        answers["/user"] = { uuid: "{u-1}", username: "ada", display_name: "Ada L", links: { avatar: { href: "http://x/a.png" } } };
        expect(await client.readAccount(forge)).toEqual({ id: "{u-1}", login: "ada", avatarUrl: null });
        expect(asked[0]?.authorization).toBe("Bearer tok");
    });

    it("lists each workspace's repositories, newest first, whichever does not answer", async () => {
        const row = (name: string, on: string, hidden = true) => ({
            full_name: name,
            is_private: hidden,
            mainbranch: { name: "trunk" },
            updated_on: on
        });
        const query = "role=member&sort=-updated_on&pagelen=100";
        answers["/user/workspaces?pagelen=100"] = {
            values: ["acme", "shut", "ada"].map((slug) => ({ workspace: { slug } }))
        };
        answers[`/repositories/acme?${query}`] = {
            values: [row("acme/old", "2028-01-01")],
            next: `${API}/repositories/acme?${query}&page=2`
        };
        answers[`/repositories/acme?${query}&page=2`] = { values: [row("acme/older", "2027-01-01", false)] };
        answers[`/repositories/ada?${query}`] = { values: [row("ada/new", "2029-01-01")] };
        const listed = await client.listRepos(forge);
        expect(listed.map((one) => one.fullName)).toEqual(["ada/new", "acme/old", "acme/older"]);
        expect(listed[2]).toEqual({
            fullName: "acme/older",
            defaultBranch: "trunk",
            private: false,
            url: "https://bitbucket.org/acme/older",
            host: "bitbucket"
        });
    });

    it("keeps what was typed inside the filter, and the token on its own server", async () => {
        answers["/user/workspaces?pagelen=100"] = {
            values: [{ workspace: { slug: "acme" } }],
            next: "https://elsewhere.example/2.0/user/workspaces?page=2"
        };
        await client.searchRepos(forge, 'acme/a" OR is_private=true');
        expect(new URL(asked[1]?.url ?? "").searchParams.get("q")).toBe('name ~ "a OR is_private=true"');
        expect(asked.every((one) => one.url.startsWith(API))).toBe(true);
    });

    it("reads a branch with a slash in its name, and its files at that commit", async () => {
        const root = `/repositories/acme/app/src/${SHA}`;
        answers["/repositories/acme/app/commits/issue%2Fone?pagelen=1"] = { values: [commit] };
        answers[`${root}/?pagelen=100`] = { values: [{ path: "web", type: "commit_directory" }] };
        answers[`${root}/?pagelen=100&max_depth=8`] = { values: [{ path: "web/package.json", type: "commit_file" }] };
        answers[`${root}/web/package.json`] = "{}";
        expect(await client.latestCommit(forge, "acme/app", "issue/one")).toEqual({
            sha: SHA,
            message: "Fix it",
            authorName: "Ada",
            authorAvatarUrl: "https://a.example/a.png"
        });
        const reader = client.forgeReader(forge, "acme/app", "issue/one");
        expect([...(await reader.tree())]).toEqual([["web", "tree"], ["web/package.json", "blob"]]);
        expect(await reader.text("web/package.json")).toBe("{}");
        expect(await reader.text("none")).toBeUndefined();
    });

    it("asks git where a branch is, and reads each commit once", async () => {
        const refs = "https://bitbucket.org/acme/watched.git/info/refs?service=git-upload-pack";
        const at = "a".repeat(40);
        const line = (sha: string, name: string) => `004a${sha} ${name}\n`;
        const says = (sha: string) =>
            `001e# service=git-upload-pack\n0000014e${at} HEAD\0multi_ack symref=HEAD:refs/heads/main\n${line(at, "refs/heads/feature/main")}${line(sha, "refs/heads/main")}0000`;
        answers[refs] = says(SHA);
        answers[`/repositories/acme/watched/commits/${SHA}?pagelen=1`] = { values: [commit] };
        for (let turn = 0; turn < 3; turn += 1)
            expect((await client.latestCommit(forge, "acme/watched", "main"))?.sha).toBe(SHA);
        expect(asked.filter((one) => one.url.startsWith(API))).toHaveLength(1);
        expect(asked[0]?.authorization).toBe(`Basic ${Buffer.from("x-token-auth:tok").toString("base64")}`);
        // Out of reach for this account now: what was read before is not repeated.
        delete answers[refs];
        expect(await client.latestCommit(forge, "acme/watched", "main")).toBeNull();
    });

    it("compares what is new against what runs, and not the other way round", async () => {
        answers["/repositories/acme/app/commits/new?exclude=old&pagelen=100"] = { values: [{ hash: "a" }, { hash: "b" }] };
        answers["/repositories/acme/app/diffstat/new..old?topic=true&pagelen=100"] = {
            values: [
                { old: null, new: { path: "added.ts" } },
                { old: { path: "was.ts" }, new: { path: "is.ts" } }
            ]
        };
        expect(await client.compareCommits(forge, "acme/app", "old", "new")).toEqual({
            aheadBy: 2,
            htmlUrl: "https://bitbucket.org/acme/app/branches/compare/new..old"
        });
        expect(await client.changedFiles(forge, "acme/app", "old", "new")).toEqual(["added.ts", "is.ts", "was.ts"]);
    });

    it("tells a fork's pull request from the repository's own, and an open one", async () => {
        const pull = (id: number, from: string) => ({
            id,
            title: "T",
            created_on: "2029-01-01",
            author: { nickname: "ada" },
            source: { branch: { name: "b" }, commit: { hash: "abc1234" }, repository: { full_name: from } }
        });
        answers["/repositories/acme/app/pullrequests?state=OPEN&pagelen=50"] = {
            values: [pull(1, "acme/app"), pull(2, "eve/app")]
        };
        answers["/repositories/acme/app/pullrequests/1"] = { state: "OPEN" };
        answers["/repositories/acme/app/pullrequests/2"] = { state: "DECLINED" };
        const open = await client.openPulls(forge, "acme/app");
        expect(open?.map((one) => one.headRepo)).toEqual(["bitbucket.org/acme/app", "bitbucket.org/eve/app"]);
        expect(await client.pullIsOpen(forge, "acme/app", 1)).toBe(true);
        expect(await client.pullIsOpen(forge, "acme/app", 2)).toBe(false);
        expect(await client.pullIsOpen(forge, "acme/app", 3)).toBeNull();
    });

    it("says what its builds said, and lists tags", async () => {
        answers["/repositories/acme/app/commit/abc/statuses?pagelen=100"] = {
            values: ["SUCCESSFUL", "FAILED", "STOPPED", "INPROGRESS"].map((state) => ({ key: "k", name: state, state }))
        };
        answers["/repositories/acme/app/refs/tags?sort=-target.date&pagelen=100"] = {
            values: [{ name: "v2", target: { hash: "abc" } }]
        };
        const { statuses } = await client.commitChecks(forge, "acme/app", "abc");
        expect(statuses.map((one) => one.state)).toEqual(["success", "failure", "failure", "pending"]);
        expect(await client.listTags(forge, "acme/app")).toEqual([{ name: "v2", sha: "abc" }]);
    });

    it("cannot see one that is not there, and files no issues", async () => {
        expect(await client.readRepo(forge, "acme/gone")).toBeNull();
        await expect(client.createForgeIssue(forge, "acme/app", "t", "b")).rejects.toThrow("no issues");
    });
});
