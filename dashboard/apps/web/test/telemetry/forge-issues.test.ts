/** Filing and linking Git issues: what counts as an issue address, and that an
 *  issue is filed only with the asker's own account. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const forges = vi.hoisted(() => ({ token: null as string | null, repository: null as unknown }));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/github-access", () => ({
    githubTokenForUser: async () => forges.token,
    listReposForUser: async () => []
}));
vi.mock("@/lib/forges/access", () => ({
    forgeRepository: async () => forges.repository,
    forgeRepoList: async () => ({ repos: [] })
}));
vi.mock("@/lib/forges/client", () => ({ createForgeIssue: vi.fn(), ForgeError: class extends Error {} }));

const { fileIssue, issueUrlSchema } = await import("@/lib/telemetry/forge-issues");
const { parseGithubRepo } = await import("@/lib/telemetry/repo-address");

const input = { repoUrl: "https://github.com/octo/app", title: "boom", body: "stack" };

describe("issue addresses", () => {
    it("takes GitHub, GitLab and Gitea issues and nothing else", () => {
        for (const url of [
            "https://github.com/octo/app/issues/4",
            "https://gitlab.example.com/g/sub/app/-/issues/12",
            "https://gitlab.example.com/g/app/-/work_items/3"
        ]) {
            expect(issueUrlSchema.safeParse(url).success).toBe(true);
        }
        for (const url of ["javascript:alert(1)", "https://github.com/octo/app", "https://u@host/a/issues/1"]) {
            expect(issueUrlSchema.safeParse(url).success).toBe(false);
        }
        expect(parseGithubRepo("https://github.com/../x")).toBeNull();
        expect(parseGithubRepo("https://github.com.evil.example/a/b")).toBeNull();
    });
});

describe("filing", () => {
    beforeEach(() => {
        forges.token = null;
        forges.repository = null;
        vi.unstubAllGlobals();
    });

    it("refuses without a connected account", async () => {
        await expect(fileIssue("u1", input)).rejects.toMatchObject({ reason: "noAccount" });
        await expect(fileIssue("u1", { ...input, repoUrl: "https://git.example.com/a/b" })).rejects.toMatchObject({
            reason: "noAccount"
        });
    });

    it("posts to GitHub with the asker's token", async () => {
        forges.token = "t";
        const fetched = vi.fn(async () => Response.json({ html_url: "https://github.com/octo/app/issues/9" }));
        vi.stubGlobal("fetch", fetched);
        expect(await fileIssue("u1", input)).toBe("https://github.com/octo/app/issues/9");
        expect(fetched.mock.calls[0]).toMatchObject([
            "https://api.github.com/repos/octo/app/issues",
            { method: "POST", headers: { Authorization: "Bearer t" } }
        ]);
    });
});
