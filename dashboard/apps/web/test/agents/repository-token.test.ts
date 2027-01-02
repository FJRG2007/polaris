/**
 * The token a session clones with: the installation's first, the starter's own
 * App sign-in when the installation does not cover the repository, and the
 * installation's refusal when neither reaches it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const github = {
    installation: null as string | null,
    personal: null as string | null,
    asked: [] as string[][]
};

vi.mock("@/lib/github-service", () => ({
    GitHubStatusError: class GitHubStatusError extends Error {},
    githubAppInstallationToken: async () => github.installation
}));
vi.mock("@/lib/github-access", () => ({
    githubAppUserTokenFor: async (...asked: string[]) => {
        github.asked.push(asked);
        return github.personal;
    }
}));

const { RepositoryTokenRefusal, sessionRepositoryToken } =
    await import("@/lib/agents/repository-token");
const { CLONE_PERMISSIONS } = await import("@/lib/github-installation-scope");

const token = (userId: string | null) =>
    sessionRepositoryToken(userId, "acme/site", CLONE_PERMISSIONS);

beforeEach(() => {
    github.installation = null;
    github.personal = null;
    github.asked = [];
});

describe("the token a session clones with", () => {
    it("is the installation's whenever there is one", async () => {
        github.installation = "fixture-installation";
        github.personal = "fixture-personal";
        expect(await token("user-1")).toBe("fixture-installation");
        expect(github.asked).toEqual([]);
    });

    it("is the starter's own when the installation does not cover the repository", async () => {
        github.personal = "fixture-personal";
        expect(await token("user-1")).toBe("fixture-personal");
        expect(github.asked).toEqual([["user-1", "acme", "site"]]);
    });

    it("keeps the installation's refusal when neither reaches it", async () => {
        await expect(token("user-1")).rejects.toBeInstanceOf(RepositoryTokenRefusal);
    });

    it("asks nobody's account for a session no person started", async () => {
        github.personal = "fixture-personal";
        await expect(token(null)).rejects.toBeInstanceOf(RepositoryTokenRefusal);
        expect(github.asked).toEqual([]);
    });
});
