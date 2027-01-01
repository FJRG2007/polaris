/**
 * `create_pull_request_review` from the call to what GitHub is sent, over a
 * real checkout and a stand-in GitHub.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ToolContext } from "./server.ts";
import { execFileSync } from "node:child_process";
import { expectsReviewOutput, getUnsubmittedReview } from "../agents/postRun.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { initToolState, primaryRepoState } from "../toolState.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commentableLinesForFile, CreatePullRequestReviewTool } from "./review.ts";

const FILE = [
    "export function total(items) {",
    "    let sum = 0;",
    "    for (const item of items) {",
    "        sum += item.price;",
    "    }",
    "    return sum;",
    "}"
];
/** Two hunks: lines 1-3 and 6-7 are in the diff, 4-5 are not. */
const PATCH = "@@ -1,3 +1,3 @@\n a\n+b\n c\n@@ -6,2 +6,2 @@\n d\n+e";

let dir = "";
let sha = "";

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "polaris-review-"));
    const git = (...args: string[]) =>
        execFileSync("git", args, { windowsHide: true, cwd: dir, encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(dir, "cart.js"), `${FILE.join("\n")}\n`);
    git("add", "cart.js");
    git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "cart");
    sha = git("rev-parse", "HEAD").trim();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Sent {
    comments?: Array<{ body: string; line: number; start_line?: number }>;
    body?: string;
}

function harness(
    options: {
        verify?: boolean;
        threads?: unknown[];
        refuse?: string;
        /** The submission lands and its answer never arrives, once. */
        lost?: boolean;
        dismissed?: string[];
        allowed?: string[];
        /** What each account may do here; one not listed cannot be read. */
        access?: Record<string, string>;
    } = {}
) {
    const published: Array<{ id: number; body: string; state: string; user: { type: string } }> =
        [];
    let lose = options.lost ?? false;
    const sent: Sent[] = [];
    const asked: string[] = [];
    const submitted: string[] = [];
    const createReview = vi.fn(async (params: Sent) => {
        if (options.refuse && params.comments?.length)
            throw Object.assign(new Error(options.refuse), { status: 422 });
        sent.push(params);
        return { data: { id: 7, node_id: "n", html_url: "u", state: "COMMENTED" } };
    });
    const toolState = initToolState({
        progressComment: undefined,
        owner: "acme",
        name: "shop",
        dir
    });
    const primary = primaryRepoState(toolState);
    primary.checkoutSha = sha;
    primary.commentableLinesByFile = new Map([["cart.js", commentableLinesForFile(PATCH)]]);
    primary.commentableLinesPullNumber = 3;
    primary.commentableLinesCheckoutSha = sha;
    const octokit = {
        rest: {
            repos: {
                getCollaboratorPermissionLevel: async ({ username }: { username: string }) => {
                    asked.push(username);
                    const permission = (options.access ?? { maintainer: "write" })[username];
                    if (!permission) throw Object.assign(new Error("Not Found"), { status: 404 });
                    return { data: { permission } };
                }
            },
            pulls: {
                get: async () => ({ data: { head: { sha }, user: { login: "someone" } } }),
                createReview,
                submitReview: async (params: { body: string }) => {
                    submitted.push(params.body);
                    published.push({
                        id: 7,
                        body: params.body,
                        state: "COMMENTED",
                        user: { type: "Bot" }
                    });
                    if (lose) {
                        lose = false;
                        throw Object.assign(new Error("socket hang up"), { status: 500 });
                    }
                    return { data: { id: 7, node_id: "n", html_url: "u", state: "COMMENTED" } };
                },
                deletePendingReview: async () => ({})
            },
            issues: { listComments: async () => ({ data: [] }), createComment: async () => ({}) }
        },
        paginate: async () => published,
        graphql: async () => ({
            repository: {
                pullRequest: {
                    reviewThreads: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: options.threads ?? []
                    }
                }
            }
        })
    };
    const ctx = {
        octokit,
        repo: { owner: "acme", name: "shop" },
        payload: { event: { trigger: "unknown" } },
        toolState,
        agentId: "claude",
        prApproveEnabled: false,
        verifyFindings: options.verify ?? false,
        dismissedFindings: options.dismissed,
        allowedFindings: options.allowed
    } as unknown as ToolContext;
    const tool = CreatePullRequestReviewTool(ctx);
    const review = async (args: Record<string, unknown>): Promise<string> => {
        const result = (await tool.execute(args as never, {} as never)) as {
            content: Array<{ text: string }>;
        };
        return result.content[0]!.text;
    };
    return { review, sent, submitted, toolState, ctx, asked };
}

const finding = (over: Record<string, unknown> = {}) => ({
    path: "cart.js",
    line: 2,
    title: "Sum starts wrong",
    body: "The total is off.",
    ...over
});

const post = (comments: unknown[]) => ({
    pull_number: 3,
    body: "> [!IMPORTANT]\n> Two problems in the cart.",
    comments
});

const inline = (sent: Sent[]) => sent.at(-1)!.comments ?? [];

describe("create_pull_request_review", () => {
    it("keeps what a finding said when it cannot sit on its line", async () => {
        const h = harness();
        await h.review(post([finding({ line: 5, title: "Lost otherwise" })]));
        expect(inline(h.sent)).toHaveLength(0);
        expect(h.submitted[0]).toContain("Lost otherwise");
        expect(h.submitted[0]).toContain("The total is off.");
    });

    it("does not send a range that runs across two hunks", async () => {
        const h = harness();
        await h.review(post([finding({ start_line: 3, line: 6 })]));
        expect(inline(h.sent)).toHaveLength(0);
        expect(h.submitted[0]).toContain("more than one diff hunk");
    });

    it("moves every finding into the body when GitHub refuses one anchor", async () => {
        const h = harness({ refuse: "Unprocessable Entity: Line could not be resolved" });
        const answer = await h.review(post([finding(), finding({ line: 6, title: "Second" })]));
        expect(answer).not.toContain("Error:");
        expect(h.sent).toHaveLength(1);
        expect(h.submitted.at(-1)).toContain("Sum starts wrong");
        expect(h.submitted.at(-1)).toContain("Second");
    });

    it("offers a suggestion to commit only when it fits its lines", async () => {
        const h = harness();
        await h.review(
            post([
                finding({ title: "Fits", suggestion: "    let sum = 0n;\n" }),
                // Repeats the line above the range: committing it would double it.
                finding({
                    title: "Off by one",
                    suggestion: "export function total(items) {\n    let sum = 1;"
                }),
                finding({ title: "Unindented", line: 6, suggestion: "return sum / 100;" }),
                finding({ title: "Same", line: 3, suggestion: FILE[2] })
            ])
        );
        const bodies = inline(h.sent).map((c) => c.body);
        expect(bodies[0]).toContain("```suggestion\n    let sum = 0n;\n```");
        for (const body of bodies.slice(1)) {
            expect(body).not.toContain("```suggestion");
            expect(body).toContain("apply by hand");
        }
    });

    it("says a finding once, and not again while its thread is open", async () => {
        const first = harness();
        await first.review(post([finding(), finding()]));
        expect(inline(first.sent)).toHaveLength(1);

        const open = {
            isResolved: false,
            path: "cart.js",
            comments: {
                nodes: [
                    {
                        body: inline(first.sent)[0]!.body,
                        author: { login: "polaris-acme", __typename: "Bot" }
                    }
                ]
            }
        };
        const again = harness({ threads: [open] });
        await again.review(post([finding({ line: 6 }), finding({ line: 6, title: "New one" })]));
        expect(inline(again.sent).map((c) => c.body.includes("New one"))).toEqual([true]);
    });

    it("asks once for proof, then posts only what the code shows", async () => {
        const h = harness({ verify: true });
        const asked = await h.review(post([finding()]));
        expect(asked).toContain("verification pass");
        expect(h.sent).toHaveLength(0);

        await h.review(
            post([
                finding({ evidence: "let sum = 0;" }),
                finding({ title: "Invented", evidence: "db.query(userInput)" }),
                finding({ title: "Unproven", line: 6 })
            ])
        );
        expect(inline(h.sent)).toHaveLength(1);
        expect(h.submitted[0]).toContain("2 possible finding(s) could not be verified");
    });

    it("asks for nothing when the pass is off", async () => {
        const h = harness({ verify: false });
        await h.review(post([finding()]));
        expect(inline(h.sent)).toHaveLength(1);
    });
});

describe("a thumbs down", () => {
    const raisedAgain = async (by: Array<string | null>, access: Record<string, string>) => {
        const first = harness();
        await first.review(post([finding()]));
        const thread = {
            isResolved: true,
            path: "cart.js",
            comments: {
                nodes: [
                    {
                        body: inline(first.sent)[0]!.body,
                        author: { login: "polaris-acme", __typename: "Bot" },
                        reactions: {
                            nodes: by.map((login) => ({ user: login ? { login } : null }))
                        }
                    }
                ]
            }
        };
        const again = harness({ threads: [thread, thread], access });
        await again.review(post([finding()]));
        return { raised: inline(again.sent).length === 1, asked: again.asked };
    };

    it("counts only from somebody who can write here", async () => {
        expect((await raisedAgain(["passer-by"], { "passer-by": "read" })).raised).toBe(true);
        expect((await raisedAgain(["passer-by"], { "passer-by": "none" })).raised).toBe(true);
        expect(
            (await raisedAgain(["passer-by", "owner"], { "passer-by": "read", owner: "admin" }))
                .raised
        ).toBe(false);
    });

    it("does not count when the access cannot be read or the account is gone", async () => {
        expect((await raisedAgain(["unknown", null], {})).raised).toBe(true);
    });

    it("asks about each person once", async () => {
        expect((await raisedAgain(["passer-by"], { "passer-by": "read" })).asked).toEqual([
            "passer-by"
        ]);
    });
});

describe("a finding somebody thumbed down", () => {
    it("is not raised again once resolved, while a fixed one may be", async () => {
        const first = harness();
        await first.review(post([finding(), finding({ line: 6, title: "Fixed one" })]));
        const [dismissed, fixed] = inline(first.sent);
        const thread = (body: string, down: number) => ({
            isResolved: true,
            path: "cart.js",
            comments: {
                nodes: [
                    {
                        body,
                        author: { login: "polaris-acme", __typename: "Bot" },
                        reactions: { nodes: down ? [{ user: { login: "maintainer" } }] : [] }
                    }
                ]
            }
        });
        const again = harness({ threads: [thread(dismissed!.body, 1), thread(fixed!.body, 0)] });
        await again.review(post([finding(), finding({ line: 6, title: "Fixed one" })]));
        expect(inline(again.sent).map((c) => c.body.includes("Fixed one"))).toEqual([true]);
    });
});

describe("a finding whose thread was resolved", () => {
    const raisedAgain = async (resolver: string) => {
        const first = harness();
        await first.review(post([finding()]));
        const thread = {
            isResolved: true,
            resolvedBy: { login: resolver },
            path: "cart.js",
            comments: {
                nodes: [
                    {
                        body: inline(first.sent)[0]!.body,
                        author: { login: "polaris-acme", __typename: "Bot" }
                    }
                ]
            }
        };
        const again = harness({ threads: [thread] });
        await again.review(post([finding()]));
        return inline(again.sent).length === 1;
    };

    it("is not raised again when a person resolved it", async () => {
        expect(await raisedAgain("dana")).toBe(false);
    });

    it("may come back when the app resolved it as fixed", async () => {
        expect(await raisedAgain("polaris-acme[bot]")).toBe(true);
    });
});

describe("a dashboard run that read a pull request", () => {
    it("is not done until it has reviewed it", () => {
        const h = harness();
        h.toolState.selectedMode = "Review";
        const run = {
            toolState: h.toolState,
            payload: { event: { trigger: "unknown" }, progressComments: true }
        } as unknown as Parameters<typeof expectsReviewOutput>[0];
        expect(getUnsubmittedReview(h.toolState, expectsReviewOutput(run))).toBe("Review");
    });
});

describe("a review whose answer was lost", () => {
    it("is recognized by its marker and not posted twice", async () => {
        const h = harness({ lost: true });
        const first = await h.review(post([finding()]));
        expect(first).toContain("socket hang up");
        const second = await h.review(post([finding()]));
        expect(second).not.toContain("socket hang up");
        expect(h.submitted).toHaveLength(1);
        expect(h.submitted[0]).toMatch(/<!-- polaris:review=[0-9a-f]{16} -->/);
    });
});

describe("the findings Polaris keeps", () => {
    const markOfFirst = async () => {
        const h = harness();
        await h.review(post([finding()]));
        return /<!-- polaris:finding=[0-9a-f]{8} -->/.exec(inline(h.sent)[0]!.body)![0];
    };

    it("does not raise one dismissed in the dashboard", async () => {
        const h = harness({ dismissed: [`cart.js\n${await markOfFirst()}`] });
        await h.review(post([finding()]));
        expect(inline(h.sent)).toHaveLength(0);
    });

    it("raises one again once its dismissal is taken back", async () => {
        const mark = await markOfFirst();
        const down = {
            isResolved: false,
            path: "cart.js",
            comments: {
                nodes: [
                    {
                        body: `**Sum starts wrong**\n\n${mark}`,
                        author: { login: "polaris-acme", __typename: "Bot" },
                        reactions: { nodes: [{ user: { login: "maintainer" } }] }
                    }
                ]
            }
        };
        const still = harness({ threads: [down] });
        await still.review(post([finding()]));
        expect(inline(still.sent)).toHaveLength(0);
        const back = harness({ threads: [down], allowed: [`cart.js\n${mark}`] });
        await back.review(post([finding()]));
        expect(inline(back.sent)).toHaveLength(1);
    });
});
