/**
 * Code review from the webhook to the comment (docs/polar-use-cases.md, section
 * 5): signed deliveries to the dashboard's own endpoint, a real review run in a
 * container started through hostd, and GitHub and the model as stubs
 * (stub/github-stub.mjs, the REVIEW- scripts of stub/model-stub.mjs).
 *
 * The run's container is `node:24` layered by ci/session-overlay.sh so that its
 * calls to GitHub reach the stub. Starts its own dashboard (ci/dashboard.sh), so
 * it runs after the night scenarios, on the same stubs.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { accountSourceKey } from "@/lib/polar/agents/code-sources";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import * as store from "@/lib/connections/store";
import { mkdirSync, readFileSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import * as repos from "@/lib/agents/reachable-repos";
import { connectGithubApp } from "@/lib/github-service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAgentRepoEnabled } from "@/lib/agents/agent-repo-service";
import { chromium, type Browser, type BrowserContext } from "playwright";

const GITHUB = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT ?? 4030}`;
const REPO = "night-owner/night-repo";
const USER_TOKEN = "gho_e2e_user_fixture_not_a_secret";
const SECRET = "e2e-webhook-fixture-not-a-secret";
const APP = "night-app[bot]";
const STATUS = "<!-- polaris-run-status -->";
const TITLE = "The loop reads one item past the end";
const MINUTE = 60_000;

const BROKEN_FILE = [
    "export function total(items) {",
    "    let sum = 0;",
    "    for (let i = 0; i <= items.length; i++) sum += items[i].price;",
    "    return sum;",
    "}",
    ""
].join("\n");

interface Comment {
    id: number;
    body: string;
    user: { login: string };
}

interface State {
    branches: Record<string, string>;
    reviews: { commit_id: string; body: string; user: { login: string } }[];
    reviewComments: (Comment & { path: string; line: number; commit_id: string; in_reply_to_id: number | null; pull: number })[];
    issueComments: (Comment & { issue: number })[];
    unknown: string[];
}

interface Pull {
    number: number;
    branch: string;
    title: string;
    head: string;
}

const read = async <T>(url: string): Promise<T> => (await (await fetch(url)).json()) as T;
const github = () => read<State>(`${GITHUB}/_gh/state`);

async function stub<T>(path: string, body: unknown): Promise<T> {
    const answer = await fetch(`${GITHUB}${path}`, { method: "POST", body: JSON.stringify(body) });
    if (!answer.ok) throw new Error(`${path} answered ${answer.status}: ${await answer.text()}`);
    return (await answer.json()) as T;
}

/** What GitHub sends, signed with the App's webhook secret. */
async function deliver(event: string, payload: object, delivery: string = randomUUID()): Promise<void> {
    const body = JSON.stringify({
        repository: { full_name: REPO, default_branch: "main" },
        sender: { login: "night-owner", type: "User" },
        ...payload
    });
    const answer = await fetch(`${s.BASE_URL}/api/deploy/github/webhook`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-github-event": event,
            "x-github-delivery": delivery,
            "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`
        },
        body
    });
    expect(answer.status, await answer.clone().text()).toBeLessThan(300);
}

const pullPayload = (pull: Pull, marker: string) => ({
    number: pull.number,
    title: pull.title,
    body: marker,
    draft: false,
    user: { login: "night-owner" },
    base: { ref: "main" },
    head: { ref: pull.branch, sha: pull.head, repo: { full_name: REPO } },
    labels: []
});

/** A developer's push and pull request. Nothing is sent to Polaris yet. */
async function openPull(marker: string): Promise<Pull> {
    const branch = `review-${marker.toLowerCase()}`;
    const { sha } = await stub<{ sha: string }>("/_gh/commit", {
        branch,
        path: "shipping.js",
        content: BROKEN_FILE,
        message: "add the total"
    });
    const title = `${marker} add the order total`;
    const opened = await stub<{ number: number }>("/_gh/pull", { head: branch, base: "main", title, body: marker });
    return { number: opened.number, branch, title, head: sha };
}

const opened = (pull: Pull, marker: string, delivery?: string) =>
    deliver("pull_request", { action: "opened", pull_request: pullPayload(pull, marker) }, delivery);

async function push(pull: Pull, marker: string, note: string): Promise<Pull> {
    const notes = Array.from({ length: 40 }, (_, index) => `${note} line ${index}`).join("\n");
    const { sha } = await stub<{ sha: string }>("/_gh/commit", {
        branch: pull.branch,
        path: "notes.js",
        content: `/*\n${notes}\n*/\n`,
        message: note
    });
    const next = { ...pull, head: sha };
    await deliver("pull_request", {
        action: "synchronize",
        before: pull.head,
        after: sha,
        pull_request: pullPayload(next, marker)
    });
    return next;
}

const runsOf = (pull: Pull) =>
    prisma.agentRun.findMany({
        where: { repoId, prNumber: pull.number },
        orderBy: { createdAt: "asc" },
        select: { id: true, trigger: true, state: true, headSha: true, error: true, report: true }
    });

/** Waits until the pull request has `count` runs and none of them is open. */
async function settled(pull: Pull, count: number) {
    return s.eventually(
        `${count} ended run(s) of #${pull.number}`,
        10 * MINUTE,
        async () => {
            const runs = await runsOf(pull);
            const open = runs.some((run) => run.state === "queued" || run.state === "running");
            return runs.length >= count && !open ? runs : null;
        },
        3_000
    ).catch(async (caught: Error) => {
        const runs = await prisma.agentRun.findMany({
            where: { repoId, prNumber: pull.number },
            select: { id: true, trigger: true, state: true, error: true, containerId: true, createdAt: true, startedAt: true }
        });
        throw new Error(`${caught.message}; its runs: ${JSON.stringify(runs)}`);
    });
}

const reviewsOf = async (head: string) => (await github()).reviews.filter((review) => review.commit_id === head);

const statusOf = async (pull: Pull) =>
    (await github()).issueComments.find((comment) => comment.issue === pull.number && comment.body.startsWith(STATUS));

/** The status comment once it says one of `words`. */
function statusSaying(pull: Pull, words: RegExp) {
    return s.eventually(
        `the status comment of #${pull.number} saying ${words}`,
        3 * MINUTE,
        async () => {
            const comment = await statusOf(pull);
            return comment && words.test(comment.body) ? comment : null;
        },
        2_000
    );
}

let browser: Browser;
let context: BrowserContext;
let repoId = "";
let seed: s.Seed;

const label = (namespace: string, key: string): string => {
    const file = new URL(`../../../messages/en-US/${namespace}.json`, import.meta.url);
    let node: unknown = JSON.parse(readFileSync(fileURLToPath(file), "utf8"));
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== "string") throw new Error(`${namespace}.${key} is not in the messages`);
    return node;
};

/** The run as Polaris shows it. */
async function inPolaris(runId: string, title: string, name: string): Promise<void> {
    const page = await context.newPage();
    try {
        await page.goto(`/polar/code-review/runs?run=${runId}`);
        await page.getByText(title).first().waitFor({ state: "visible", timeout: MINUTE });
        await page.screenshot({
            path: join(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", `review-${name}.png`),
            fullPage: true
        });
    } finally {
        await page.close();
    }
}

function dashboard(): Promise<void> {
    const script = fileURLToPath(new URL("./ci/dashboard.sh", import.meta.url));
    return new Promise((resolve, reject) => {
        const child = spawn("bash", [script], { stdio: "inherit" });
        child.on("error", reject);
        child.on("close", (code) =>
            code === 0 ? resolve() : reject(new Error(`ci/dashboard.sh ended with ${code}`))
        );
    });
}

beforeAll(async () => {
    const keyFile = process.env.E2E_GITHUB_APP_KEY;
    if (!keyFile) throw new Error("E2E_GITHUB_APP_KEY is not set: start stub/github-stub.mjs first");
    seed = s.readSeed();
    mkdirSync(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", { recursive: true });
    await connectGithubApp({ appId: "100001", pem: readFileSync(keyFile, "utf8"), webhookSecret: SECRET });
    await store.saveConnection(seed.userId, {
        provider: "github",
        accountId: "4242",
        label: "night-owner",
        method: "oauth",
        scope: "repo",
        credential: { accessToken: USER_TOKEN },
        signIn: false
    });
    const repo = await repos.connectSessionRepo(seed.userId, REPO);
    if (!("id" in repo)) throw new Error(`the repository was refused: ${JSON.stringify(repo)}`);
    repoId = repo.id;
    await setAgentRepoEnabled(seed.userId, repoId, true);
    // Reviews run on this server, and every push is reviewed: what the two
    // switches on the repository's screen write.
    await prisma.agentRepo.update({
        where: { id: repoId },
        data: { execution: "server", review: JSON.stringify({ incremental: true, pushMode: "all" }) }
    });

    await dashboard();
    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    await (await s.signIn(context, "coder")).close();
}, 10 * MINUTE);

afterAll(async () => {
    const unknown = await github()
        .then((state) => state.unknown)
        .catch(() => []);
    if (unknown.length) console.log("GitHub paths the stub did not know:", [...new Set(unknown)]);
    await browser?.close();
});

describe("a pull request under review", () => {
    let first: Pull;
    let rootId = 0;

    it("R1: is reviewed once per push, on GitHub and in Polaris", { timeout: 20 * MINUTE }, async () => {
        first = await openPull("REVIEW-OK");
        const delivery = randomUUID();
        await opened(first, "REVIEW-OK", delivery);
        // The same delivery again, and another one about the same commit.
        await opened(first, "REVIEW-OK", delivery);
        await opened(first, "REVIEW-OK");

        const runs = await settled(first, 1);
        expect(runs, JSON.stringify(runs)).toHaveLength(1);
        expect(runs[0]!.state, runs[0]!.error ?? "").toBe("succeeded");
        expect(await reviewsOf(first.head)).toHaveLength(1);
        const findings = (await github()).reviewComments.filter((comment) => comment.pull === first.number);
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ path: "shipping.js", line: 3, commit_id: first.head });
        expect(findings[0]!.body).toContain(TITLE);
        rootId = findings[0]!.id;
        await statusSaying(first, /Review posted/);
        expect(runs[0]!.report).toBeTruthy();
        await inPolaris(runs[0]!.id, first.title, "posted");
    });

    it("R2: answers a reply in its thread", { timeout: 20 * MINUTE }, async () => {
        await deliver("pull_request_review_comment", {
            action: "created",
            comment: {
                id: rootId + 100_000,
                in_reply_to_id: rootId,
                body: `ANSWER-ME-${rootId} why is this a problem?`,
                path: "shipping.js",
                user: { login: "night-owner", type: "User" },
                author_association: "OWNER"
            },
            pull_request: pullPayload(first, "REVIEW-OK")
        });
        const answer = await s.eventually(
            "the answer in the thread",
            15 * MINUTE,
            async () =>
                (await github()).reviewComments.find((comment) => comment.in_reply_to_id === rootId) ?? null,
            3_000
        );
        expect(answer.user.login).toBe(APP);
        expect(answer.body).toContain("POLAR-ANSWER");
        await settled(first, 2);
    });

    it("R2: does not raise a thread a person resolved again", { timeout: 20 * MINUTE }, async () => {
        await stub("/_gh/resolve", { commentId: rootId, by: "night-owner" });
        const pushed = await push(first, "REVIEW-OK", "second push");
        const runs = await settled(pushed, 3);
        expect(runs.at(-1)!.state, runs.at(-1)!.error ?? "").toBe("succeeded");
        expect(await reviewsOf(pushed.head)).toHaveLength(1);
        const roots = (await github()).reviewComments.filter(
            (comment) => comment.pull === first.number && !comment.in_reply_to_id
        );
        expect(roots.map((comment) => comment.id)).toEqual([rootId]);
        first = pushed;
    });

    it("R4: fixes the findings on the same branch when asked", { timeout: 20 * MINUTE }, async () => {
        const status = (await statusOf(first))!;
        const box = "- [ ] <!-- polaris:action=autofix";
        expect(status.body).toContain(box);
        await deliver("issue_comment", {
            action: "edited",
            issue: { number: first.number, pull_request: {} },
            comment: {
                id: status.id,
                body: status.body.replace(box, "- [x] <!-- polaris:action=autofix"),
                updated_at: new Date().toISOString(),
                user: { login: APP, type: "Bot" }
            },
            changes: { body: { from: status.body } }
        });
        const head = await s.eventually(
            "a commit on the branch",
            15 * MINUTE,
            async () => {
                const sha = (await github()).branches[first.branch];
                return sha && sha !== first.head ? sha : null;
            },
            3_000
        );
        expect(head).toBeTruthy();
        const files = await read<string[]>(`${GITHUB}/_gh/files/${encodeURIComponent(first.branch)}`);
        expect(files).toContain("shipping.js");
        const text = await (await fetch(`${GITHUB}/_gh/text/${first.branch}/shipping.js`)).text();
        expect(text).toContain("i < items.length");
        await settled(first, 4);
    });

    it("R3: a push while a review runs replaces it", { timeout: 25 * MINUTE }, async () => {
        const old = await openPull("REVIEW-SLOW");
        await opened(old, "REVIEW-SLOW");
        // The model has the first review's turn and holds it.
        await s.eventually(
            "the review reaching the model",
            12 * MINUTE,
            async () =>
                (await s.stubRequests()).some((request) => JSON.stringify(request.body).includes("REVIEW-SLOW"))
                    ? true
                    : null,
            3_000
        );
        const pushed = await push(old, "REVIEW-SLOW", "while it ran");
        await fetch(`${s.STUB_URL}/_e2e/release`, { method: "POST" });
        const runs = await settled(pushed, 2);
        expect(runs.map((run) => run.state)).toEqual(["cancelled", "succeeded"]);
        expect(await reviewsOf(old.head)).toHaveLength(0);
        expect(await reviewsOf(pushed.head)).toHaveLength(1);
    });

    it("says what happened when the model answers an error", { timeout: 20 * MINUTE }, async () => {
        const pull = await openPull("REVIEW-ERR");
        await opened(pull, "REVIEW-ERR");
        const [run] = await settled(pull, 1);
        expect(run!.state).toBe("failed");
        expect(run!.error).toBeTruthy();
        expect(await reviewsOf(pull.head)).toHaveLength(0);
        await statusSaying(pull, /failed/i);
        await inPolaris(run!.id, pull.title, "error");
    });

    it("says no review was posted when the model answers something else", { timeout: 20 * MINUTE }, async () => {
        const pull = await openPull("REVIEW-NOISE");
        await opened(pull, "REVIEW-NOISE");
        const [run] = await settled(pull, 1);
        expect(await reviewsOf(pull.head)).toHaveLength(0);
        await statusSaying(pull, /No new review was posted|failed/i);
        await inPolaris(run!.id, pull.title, "noise");
    });
});

/** D8: everything about the session's pull request without leaving the session. */
describe("a session's pull request", () => {
    it("D8: commits, opens it, reads its check and a comment, and sends both to the agent", { timeout: 15 * MINUTE }, async () => {
        const page = await context.newPage();
        const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
        const heard = (words: string) =>
            s.eventually(
                `the agent being told ${words}`,
                4 * MINUTE,
                async () => (s.userTexts(await s.stubRequests()).some((text) => text.includes(words)) ? true : null),
                2_000
            );
        await page.addInitScript(
            (stored) => {
                for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
            },
            {
                "polar.mode": "code",
                "polar.code.repo": repoId,
                "polar.code.pick": JSON.stringify({
                    source: accountSourceKey(seed.modelKeyId),
                    provider: "anthropic",
                    model: null
                }),
                "polar.code.permissionMode": "full"
            }
        );
        await page.goto("/polar?session=new");
        await page.getByRole("textbox", { name: s.STRINGS.promptLabel }).fill("D8-WRITE: make the change, commit nothing.");
        const since = new Date();
        await button(s.STRINGS.start).click();
        const session = await s.eventually("the session", 2 * MINUTE, () =>
            prisma.agentSession.findFirst({
                where: { startedById: seed.userId, createdAt: { gte: since } },
                select: { id: true, branch: true }
            })
        );
        try {
            await heard("D8-WRITE");
            await page.goto(`/polar?session=${session.id}`);

            // Commit and push, in the session's panel.
            await button(s.text("bench.dock.show")).click();
            await page.getByRole("tab", { name: s.text("code.pane.changes"), exact: true }).first().click();
            const message = page.getByRole("textbox", { name: s.text("bench.git.message") });
            await message.waitFor({ timeout: 5 * MINUTE });
            await message.fill("D8 commit by hand");
            await button(new RegExp(`^${s.text("bench.git.commitAll")}`)).click();
            await page.getByText(s.text("bench.git.committed")).first().waitFor({ timeout: 2 * MINUTE });

            // Open the pull request, from the session's changes.
            await button(s.text("code.pane.open")).click();
            await button(label("agents", "session.ship.open")).click();
            const dialog = page.getByRole("dialog").last();
            await dialog.getByLabel(label("agents", "session.ship.title")).fill("D8 from the session");
            await button(label("agents", "session.ship.submit")).click();
            const pull = await s.eventually("the pull request", 3 * MINUTE, async () => {
                const answer = await fetch(`${GITHUB}/_to/api.github.com/repos/${REPO}/pulls`, {
                    headers: { authorization: `Bearer ${USER_TOKEN}` }
                });
                const list = (await answer.json()) as { number: number; head: { ref: string } }[];
                return list.find((entry) => entry.head.ref === session.branch) ?? null;
            });

            // A reviewer comments on a line.
            const commented = await fetch(`${GITHUB}/_to/api.github.com/repos/${REPO}/pulls/${pull.number}/reviews`, {
                method: "POST",
                headers: { authorization: `Bearer ${USER_TOKEN}` },
                body: JSON.stringify({
                    event: "COMMENT",
                    body: "One thing.",
                    comments: [{ path: "night-broken.txt", line: 1, body: "D8-COMMENT: say why this file exists." }]
                })
            });
            expect(commented.ok).toBe(true);

            // The failing check, read and sent.
            await page.goto(`/polar?session=${session.id}`);
            const checks = button(/1 failed|failed/i).first();
            await checks.waitFor({ timeout: 3 * MINUTE });
            await checks.click();
            await page.getByText("night-check").first().waitFor();
            await button(label("agents", "session.checks.sendFailing")).click();
            await heard("night-check");
            await page.keyboard.press("Escape");

            // The comment, read in the pull request's pane and sent.
            await button(s.text("code.pane.open")).click();
            const pane = { name: s.text("code.pane.pull"), exact: true };
            await page.getByRole("tab", pane).or(page.getByRole("radio", pane)).or(page.getByRole("button", pane)).first().click();
            await page.getByText("D8-COMMENT").first().waitFor({ timeout: 2 * MINUTE });
            await button(label("agents", "session.pr.sendToAgent")).first().click();
            await heard("D8-COMMENT");
            await page.screenshot({
                path: join(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", "review-d8.png")
            });
        } finally {
            await page.close();
            await s.stopSession(session.id);
        }
    });
});
