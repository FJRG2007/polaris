/**
 * GitLab merge request events, through the route gitlab.com delivers them to:
 * only a delivery carrying a project's own secret is heard, the review
 * settings decide which merge requests are reviewed (opened, pushed to, Smart
 * detect, drafts, forks), a head is reviewed once however often GitLab
 * delivers it, and the review lands on the merge request as a note.
 */

import * as core from "@polaris/core";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "s".repeat(64);
const HASH = createHash("sha256").update(SECRET).digest("hex");

const KnownRequestError = vi.hoisted(
    () =>
        class KnownRequestError extends Error {
            public constructor(public readonly code: string) {
                super(code);
            }
        }
);

const db = vi.hoisted(() => ({
    repos: [] as Array<Record<string, unknown>>,
    runs: [] as Array<{
        repoId: string;
        mrIid: number;
        headSha: string;
        trigger: string;
        state: string;
    }>,
    updates: [] as Array<Record<string, unknown>>
}));
const defaults = vi.hoisted(() => ({
    pullRequests: null as boolean | null,
    review: {} as Record<string, unknown>
}));
const ask = vi.hoisted(() => vi.fn());

vi.mock("@polaris/db", () => ({
    Prisma: { PrismaClientKnownRequestError: KnownRequestError },
    prisma: {
        gitlabReviewRepo: {
            findMany: vi.fn(async ({ where }: { where: { projectId: number } }) =>
                db.repos.filter(
                    (repo) => repo.projectId === where.projectId && repo.hookId !== null
                )
            )
        },
        gitlabReviewRun: {
            updateMany: vi.fn(async () => ({ count: 0 })),
            deleteMany: vi.fn(async () => ({ count: 0 })),
            findFirst: vi.fn(async () => null),
            findMany: vi.fn(async () => []),
            count: vi.fn(
                async ({ where }: { where: { repoId: string; mrIid: number; trigger: string } }) =>
                    db.runs.filter(
                        (run) =>
                            run.repoId === where.repoId &&
                            run.mrIid === where.mrIid &&
                            run.trigger === where.trigger
                    ).length
            ),
            create: vi.fn(
                async ({
                    data
                }: {
                    data: { repoId: string; mrIid: number; headSha: string; trigger: string };
                }) => {
                    if (
                        db.runs.some(
                            (run) =>
                                run.repoId === data.repoId &&
                                run.mrIid === data.mrIid &&
                                run.headSha === data.headSha
                        )
                    )
                        throw new KnownRequestError("P2002");
                    db.runs.push({ ...data, state: "running" });
                    return { id: `run-${db.runs.length}` };
                }
            ),
            update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                db.updates.push(data);
                return {};
            })
        }
    }
}));
vi.mock("@/lib/code-review/review-memory", () => ({
    gitlabRepoKey: (id: number) => `gitlab:${id}`,
    dismissalsFor: async () => ({ dismissed: [], allowed: [] }),
    guidanceInstructions: async () => "",
    recordFindings: async () => undefined,
    recordReply: async () => undefined
}));
vi.mock(
    "@polaris/agent-runtime/shared",
    async () => await import("../../../../packages/agent-runtime/utils/reviewGuard")
);
vi.mock("@/lib/domain-service", () => ({
    publicAppUrl: async () => "https://polaris.example.test"
}));
vi.mock("@/lib/connections/store", () => ({
    listConnections: async () => [{ id: "link-1", method: "token" }],
    readCredential: async () => ({ token: "glpat-fixture" })
}));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    ownReviewDefaults: async () => ({
        pullRequests: defaults.pullRequests,
        review: { ...core.INHERIT_REVIEW, ...defaults.review },
        platform: {
            publicRepos: null,
            privateRepos: null,
            pullRequests: null,
            review: core.INHERIT_REVIEW
        }
    })
}));
vi.mock("@/lib/automations/nodes/polar-model", () => ({
    polarAsker: async () => ({ ask })
}));

import { POST } from "@/app/api/code-review/gitlab/webhook/route";

const fetchMock = vi.fn();

function deliver(
    attrs: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
    secret = SECRET
) {
    return POST(
        new Request("https://polaris.example.test/api/code-review/gitlab/webhook", {
            method: "POST",
            headers: { "x-gitlab-token": secret, "x-gitlab-event": "Merge Request Hook" },
            body: JSON.stringify({
                object_kind: "merge_request",
                user: { username: "dana" },
                project: { id: 42 },
                labels: [],
                object_attributes: {
                    iid: 7,
                    title: "Add the export button",
                    action: "open",
                    draft: false,
                    target_branch: "main",
                    source_project_id: 42,
                    target_project_id: 42,
                    last_commit: { id: "abc1234" },
                    ...attrs
                },
                ...extra
            })
        })
    ).then((response) => response.json() as Promise<{ started: number }>);
}

beforeEach(() => {
    vi.clearAllMocks();
    db.repos = [
        {
            id: "repo-1",
            ownerId: "owner-1",
            projectId: 42,
            isPrivate: true,
            pullRequests: true,
            hookId: 9,
            hookTokenHash: HASH
        }
    ];
    db.runs = [];
    db.updates = [];
    defaults.pullRequests = null;
    defaults.review = {};
    ask.mockResolvedValue({
        text: JSON.stringify({
            summary: "Looks right; one null check is missing in export.ts.",
            findings: []
        }),
        steps: 1,
        model: "m"
    });
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/merge_requests/7/changes"))
            return Response.json({
                changes: [
                    {
                        old_path: "src/export.ts",
                        new_path: "src/export.ts",
                        diff: "@@\n+const a = 1;\n"
                    }
                ]
            });
        if (url.includes("/repository/compare"))
            return Response.json({
                diffs: [{ old_path: "README.md", new_path: "README.md", diff: "+docs\n" }]
            });
        if (url.endsWith("/merge_requests/7/notes") && init?.method === "POST")
            return Response.json({ id: 1 });
        if (url.endsWith("/merge_requests/7")) return Response.json({ diff_refs: null });
        if (url.includes("/merge_requests/7/discussions")) return Response.json([]);
        if (url.endsWith("/user")) return Response.json({ id: 1, username: "dana" });
        if (url.includes("/statuses/")) return Response.json({});
        return new Response(null, { status: 404 });
    });
});

describe("the GitLab webhook", () => {
    it("reviews an opened merge request and posts the review on it", async () => {
        expect(await deliver()).toEqual({ started: 1 });
        await vi.waitFor(() =>
            expect(db.updates).toContainEqual({ state: "succeeded", error: null })
        );
        const note = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/notes"));
        expect(note?.[0]).toBe("https://gitlab.com/api/v4/projects/42/merge_requests/7/notes");
        expect(JSON.parse(String(note?.[1]?.body)).body).toContain("one null check is missing");
        expect((note?.[1]?.headers as Record<string, string>)["PRIVATE-TOKEN"]).toBe(
            "glpat-fixture"
        );
        expect(ask.mock.calls[0]?.[0].prompt).toContain("src/export.ts");
        expect(db.updates).toContainEqual({ state: "succeeded", error: null });
    });

    it("hears nothing without the project's own secret", async () => {
        expect(await deliver({}, {}, "wrong")).toEqual({ started: 0 });
        expect(db.runs).toHaveLength(0);
        const refused = await POST(
            new Request("https://polaris.example.test/x", { method: "POST", body: "{}" })
        );
        expect(refused.status).toBe(401);
    });

    it("reviews one head once, however often GitLab delivers it", async () => {
        expect(await deliver()).toEqual({ started: 1 });
        expect(await deliver({ action: "reopen" })).toEqual({ started: 0 });
    });

    it("reviews new commits only when the trigger asks for it", async () => {
        const push = { action: "update", oldrev: "0000001", last_commit: { id: "def5678" } };
        expect(await deliver(push)).toEqual({ started: 0 });
        defaults.review = { incremental: true, pushMode: "all" };
        expect(await deliver(push)).toEqual({ started: 1 });
    });

    it("skips a push of docs under Smart detect", async () => {
        defaults.review = { incremental: true, pushMode: "smart" };
        expect(
            await deliver({ action: "update", oldrev: "0000001", last_commit: { id: "def5678" } })
        ).toEqual({
            started: 0
        });
        expect(
            fetchMock.mock.calls.some(([url]) =>
                String(url).includes("/repository/compare?from=0000001")
            )
        ).toBe(true);
    });

    it("follows the personal default when the project has no switch of its own", async () => {
        db.repos[0]!.pullRequests = null;
        defaults.pullRequests = false;
        expect(await deliver()).toEqual({ started: 0 });
        defaults.pullRequests = true;
        expect(await deliver()).toEqual({ started: 1 });
    });

    it("lets the project's own switch win over the default", async () => {
        db.repos[0]!.pullRequests = false;
        defaults.pullRequests = true;
        expect(await deliver()).toEqual({ started: 0 });
    });

    it("leaves drafts and forks alone, and reviews a draft once it is ready", async () => {
        expect(await deliver({ draft: true })).toEqual({ started: 0 });
        expect(await deliver({ source_project_id: 99 })).toEqual({ started: 0 });
        expect(
            await deliver(
                { action: "update" },
                { changes: { draft: { previous: true, current: false } } }
            )
        ).toEqual({ started: 1 });
    });

    it("ignores other events and unreadable bodies", async () => {
        const other = await POST(
            new Request("https://polaris.example.test/x", {
                method: "POST",
                headers: { "x-gitlab-token": SECRET, "x-gitlab-event": "Push Hook" },
                body: "{}"
            })
        );
        expect(await other.json()).toEqual({ started: 0 });
        const broken = await POST(
            new Request("https://polaris.example.test/x", {
                method: "POST",
                headers: { "x-gitlab-token": SECRET, "x-gitlab-event": "Merge Request Hook" },
                body: "{"
            })
        );
        expect(broken.status).toBe(400);
    });
});
