/**
 * The GitHub repository list when GitHub does not answer: a first read fails
 * out loud instead of reading as an empty account, and a later failure keeps
 * the list already read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const github = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findMany: vi.fn(async () => []) },
        agentDefaults: { findMany: vi.fn(async () => []) }
    }
}));
vi.mock("@/lib/github-access", () => ({
    githubCredentialsForUser: async () => [{ id: "cred-1" }],
    listReposForUser: github.list
}));
vi.mock("@/lib/code-review/gitlab-review", () => ({
    gitlabReviewOn: async () => false,
    gitlabReviewRows: async () => new Map()
}));
vi.mock("@/lib/code-review/gitlab-api", () => ({
    gitlabTokenForUser: async () => null,
    listGitlabProjects: async () => ({})
}));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    getPlatformAgentDefaults: async () => ({ pullRequests: null }),
    GENERAL_SCOPE: "*",
    scopeOf: (name: string) => name.split("/")[0]
}));

import { forgetGithubList, listCodeReviewRepos } from "@/lib/code-review/repo-listing";

const query = { provider: "github" as const, search: "", cursor: null };

beforeEach(() => {
    github.list.mockReset();
    forgetGithubList("user-1");
});

describe("the GitHub repository list", () => {
    it("fails a first read instead of showing an empty account, and does not keep the failure", async () => {
        github.list.mockRejectedValueOnce(new Error("GitHub is down"));
        await expect(listCodeReviewRepos("user-1", query)).rejects.toThrow();
        github.list.mockResolvedValueOnce([{ fullName: "acme/app", private: false }]);
        const page = await listCodeReviewRepos("user-1", query);
        expect(page.repos.map((repo) => repo.fullName)).toEqual(["acme/app"]);
    });

    it("keeps the list already read when a fresh read fails", async () => {
        github.list.mockResolvedValueOnce([{ fullName: "acme/app", private: false }]);
        await listCodeReviewRepos("user-1", query);
        github.list.mockRejectedValueOnce(new Error("GitHub is down"));
        const page = await listCodeReviewRepos("user-1", { ...query, search: "acme" });
        expect(page.repos.map((repo) => repo.fullName)).toEqual(["acme/app"]);
    });
});
