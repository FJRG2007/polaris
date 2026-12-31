/** A service that follows tags: what a new one deploys, and what it leaves alone. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    apps: [] as Record<string, unknown>[],
    tags: [] as { name: string; sha: string }[] | null,
    marks: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async () => state.apps,
            updateMany: async (input: { data: { lastTag: string } }) => {
                state.marks.push(input.data.lastTag);
                return { count: 1 };
            }
        }
    }
}));
const deploy = vi.fn(async (..._args: unknown[]) => true);
vi.mock("@/lib/deploy/ci-wait", () => ({ deployOrHold: deploy }));
vi.mock("@/lib/deploy/source-repository", () => ({
    sourceRepository: async () => ({
        name: "acme/web",
        tags: async () => state.tags,
        latestCommit: async (sha: string) => ({
            sha,
            message: "fix: a thing\n\nmore",
            authorName: "ada",
            authorAvatarUrl: null
        })
    })
}));

const { deployTagsOf, startingMark, taggedMessage } = await import("@/lib/deploy/tag-deploys");
const source = JSON.stringify({ repoUrl: "https://github.com/acme/web", branch: "main" });

const app = (change: Record<string, unknown> = {}) => ({
    id: "web",
    autoDeploy: true,
    waitForCi: false,
    lastDeployedSha: "old",
    sourceConfig: source,
    tagPattern: "v*",
    lastTag: "v1.0.0 a",
    environment: { branch: null, project: { ownerId: "owner" } },
    ...change
});

beforeEach(() => {
    state.apps = [app()];
    state.tags = [
        { name: "v1.0.0", sha: "a" },
        { name: "v1.1.0", sha: "b" }
    ];
    state.marks = [];
    deploy.mockReset();
    deploy.mockResolvedValue(true);
});

describe("a tag pushed to a repository", () => {
    it("deploys the commit it points at, and is remembered", async () => {
        expect(await deployTagsOf("Acme/Web")).toBe(1);
        expect(deploy.mock.calls[0]?.[2]).toMatchObject({
            commitSha: "b",
            commitMessage: "v1.1.0 - fix: a thing",
            branch: "v1.1.0"
        });
        expect(state.marks).toEqual(["v1.1.0 b"]);
    });

    it("leaves other repositories, other tags and branch environments alone", async () => {
        expect(await deployTagsOf("acme/api")).toBe(0);
        state.apps = [
            app({ tagPattern: "api-*" }),
            app({ environment: { branch: "x", project: { ownerId: "owner" } } })
        ];
        expect(await deployTagsOf("acme/web")).toBe(0);
        expect(deploy).not.toHaveBeenCalled();
    });

    it("only notes where the tags stand on the first look", async () => {
        state.apps = [app({ lastTag: null })];
        expect(await deployTagsOf("acme/web")).toBe(0);
        expect(deploy).not.toHaveBeenCalled();
        expect(state.marks).toEqual(["v1.1.0 b"]);
    });

    it("tries again when the deploy could not start, or the tags could not be read", async () => {
        deploy.mockRejectedValueOnce(new Error("no room"));
        expect(await deployTagsOf("acme/web")).toBe(0);
        state.tags = null;
        expect(await deployTagsOf("acme/web")).toBe(0);
        expect(state.marks).toEqual([]);
    });
});

it("starts from the tag that is there, so following tags deploys nothing by itself", async () => {
    expect(await startingMark("owner", source, "v*")).toBe("v1.1.0 b");
    expect(await startingMark("owner", source, "x*")).toBe("");
    state.tags = null;
    expect(await startingMark("owner", source, "v*")).toBeNull();
});

it("says a tag once when the commit says nothing else", () => {
    expect(taggedMessage("v1", "v1")).toBe("v1");
    expect(taggedMessage("v1", null)).toBe("v1");
});
