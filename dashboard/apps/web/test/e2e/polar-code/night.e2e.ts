/**
 * The night: a person gives a task and does not touch it again until it is
 * done (docs/polar-use-cases.md, section 1). Real dashboard, real session
 * machine, real Claude Code; GitHub and the model are stubs
 * (stub/github-stub.mjs, the NIGHT- scripts of stub/model-stub.mjs).
 *
 * After a task is handed over, the test only reads: GitHub's state, the
 * database, and what the stubs were sent.
 *
 * The product waits minutes between its looks. Rather than shorten those in the
 * product, `hurry` makes the rows it waits on look older. The one interval with
 * a setting, POLARIS_PULL_FACTS_SWEEP_MS, is set by the workflow.
 *
 * Starts its own dashboard (ci/dashboard.sh) with GitHub and the model hosts
 * sent to the stubs, so it runs after every other scenario.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as s from "./support/session";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import * as store from "@/lib/connections/store";
import { createTask } from "@/lib/tasks/task-service";
import * as modelKeys from "@/lib/agents/model-keys";
import { signinSlug } from "@/lib/agents/agent-signins";
import * as repos from "@/lib/agents/reachable-repos";
import { createSpace } from "@/lib/tasks/space-service";
import * as limits from "@/lib/agents/agent-usage-limits";
import { connectGithubApp } from "@/lib/github-service";
import { accountSourceKey } from "@/lib/polar/agents/code-sources";
import { setAgentRepoEnabled } from "@/lib/agents/agent-repo-service";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const GITHUB = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT ?? 4030}`;
const REPO = "night-owner/night-repo";
/** The stub's fixture for the person's own GitHub sign-in. */
const USER_TOKEN = "gho_e2e_user_fixture_not_a_secret";
const MINUTE = 60_000;

interface Pull {
    number: number;
    merged: boolean;
    state: string;
    head: { ref: string };
}

interface GitHubState {
    branches: Record<string, string>;
    pulls: Pull[];
    pushes: { branch: string; by: string }[];
    merges: { number: number; by: string }[];
    unknown: string[];
}

interface Night {
    sent: Record<string, number>;
    results: Record<string, { at: number; text: string }>;
    faults: number[];
    judged: number;
    compacted?: boolean;
}

const read = async <T>(url: string): Promise<T> => (await (await fetch(url)).json()) as T;
const github = () => read<GitHubState>(`${GITHUB}/_gh/state`);
const night = async (name: string): Promise<Night | undefined> =>
    (await read<Record<string, Night>>(`${s.STUB_URL}/_e2e/night`))[name];
const filesOn = (branch: string) => read<string[]>(`${GITHUB}/_gh/files/${encodeURIComponent(branch)}`);

const label = (namespace: string, key: string): string => {
    const file = new URL(`../../../messages/en-US/${namespace}.json`, import.meta.url);
    let node: unknown = JSON.parse(readFileSync(fileURLToPath(file), "utf8"));
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== "string") throw new Error(`${namespace}.${key} is not in the messages`);
    return node;
};

/** (Re)starts the dashboard with this process's environment. */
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

/** The sessions of the scenario that is running. */
const watched: string[] = [];

/** Ages what the product's waits are measured from, for the watched sessions. */
async function hurry(): Promise<void> {
    const now = Date.now();
    // A pull request is read again five minutes after the last reading.
    await prisma.sessionPullFacts.updateMany({
        where: { sessionId: { in: watched }, state: "open", fetchedAt: { lt: new Date(now - 30_000) } },
        data: { fetchedAt: new Date(now - 6 * MINUTE) }
    });
    const rows = await prisma.agentSession.findMany({
        where: { id: { in: watched } },
        select: { id: true, goal: true, turnFailedAt: true }
    });
    for (const row of rows) {
        // A failed turn is tried again five minutes later, by the sweep of quiet sessions.
        if (row.turnFailedAt && row.turnFailedAt.getTime() > now - 5 * MINUTE) {
            const old = new Date(now - 6 * MINUTE);
            await prisma.agentSession.update({
                where: { id: row.id },
                data: { turnFailedAt: old, lastEventAt: old }
            });
        }
        // A merge waits two minutes for checks that have not started yet.
        const goal = row.goal as { finish?: { status?: string; head?: string | null; at?: number } } | null;
        const finish = goal?.finish;
        if (finish?.status === "opened" && finish.head && (finish.at ?? 0) > now - 2 * MINUTE) {
            await prisma.agentSession.updateMany({
                where: { id: row.id, goal: { equals: row.goal ?? undefined } },
                data: { goal: { ...goal, finish: { ...finish, at: now - 3 * MINUTE } } }
            });
        }
    }
}

/** A model the Anthropic key serves, as the catalog lists one on a real install:
 *  a key's default model is picked from its own provider's list. */
async function anthropicModel(): Promise<void> {
    const row = {
        slug: "anthropic/claude-sonnet-5-6",
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6"
    };
    await prisma.agentModel.upsert({ where: { slug: row.slug }, create: row, update: row });
}

/** Gemini CLI signs in with a Google AI key; an earlier file may have left one. */
async function googleKey(): Promise<void> {
    // sessions-other.e2e.ts runs on this database too and may have added one.
    if (await prisma.userModelKey.count({ where: { provider: "google-ai" } })) return;
    await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "google-ai",
        name: "Night google-ai key",
        secret: "e2e-key--google-ai--x",
        config: {}
    });
}

let browser: Browser;
let context: BrowserContext;
let seed: s.Seed;
let planId = "";
let repoId = "";
let spaceId = "";
let listId = "";
let hurrying: ReturnType<typeof setInterval>;

/** The session a screen has just started, watched from here on. */
async function startedAfter(since: Date): Promise<{ id: string; cli: string; branch: string }> {
    const session = await s.eventually("the session", 2 * MINUTE, () =>
        prisma.agentSession.findFirst({
            where: { startedById: seed.userId, createdAt: { gte: since } },
            orderBy: { createdAt: "desc" },
            select: { id: true, cli: true, branch: true }
        })
    );
    watched.push(session.id);
    return session;
}

/** What somebody who works on their Claude plan has kept as their last pick: a
 *  plan runs on its maker's tool. */
const planPick = () => JSON.stringify({ source: accountSourceKey(planId), provider: "anthropic", model: null });

/** And somebody who pays with an Anthropic key, which runs on Polaris's own agent. */
const keyPick = () =>
    JSON.stringify({ source: accountSourceKey(seed.modelKeyId), provider: "anthropic", model: null });

/** Writes a task and gives it to an agent from its page, then closes the page. */
async function handOver(name: string, finish: "branch" | "pull" | "merge") {
    const task = await createTask(
        seed.userId,
        spaceId,
        core.taskCreateSchema.parse({
            listId,
            name: `NIGHT-${name} add a line to the readme`,
            description: "Add one line to README.md and commit it."
        })
    );
    const page = await context.newPage();
    await page.addInitScript((pick) => localStorage.setItem("polar.code.pick", pick), planPick());
    await page.goto(`/tasks/t/${task.id}`);
    await page.getByRole("button", { name: label("tasksDetail", "agent.giveThis") }).click();
    const dialog = page.getByRole("dialog").last();
    await dialog.getByLabel(label("tasksDetail", "agent.finish.label")).click();
    await page.getByRole("option", { name: label("tasksDetail", `agent.finish.${finish}.name`) }).click();
    const since = new Date();
    await dialog.getByRole("button", { name: label("tasksDetail", "agent.start"), exact: true }).click();
    const session = await startedAfter(since);
    await page.close();
    // The tool the task was meant to be run by: everything below rests on it.
    expect(session.cli).toBe("claude");
    return { ...session, taskId: task.id };
}

/** Starts a task from the Code composer, then closes the page. */
async function compose(name: string, finish: "pull" | "merge", mode: core.SessionPermissionMode) {
    const page: Page = await context.newPage();
    await page.addInitScript(
        (stored) => {
            for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
        },
        {
            "polar.mode": "code",
            "polar.code.repo": repoId,
            "polar.code.pick": keyPick(),
            "polar.code.permissionMode": mode
        }
    );
    await page.goto("/polar?session=new");
    await page.getByRole("button", { name: new RegExp(`^${s.text("code.options.title")}:`) }).click();
    await page
        .getByRole("menuitemradio", { name: new RegExp(`^${s.text(`code.finish.${finish}.name`)}`) })
        .click();
    await page.keyboard.press("Escape");
    await page
        .getByRole("textbox", { name: s.STRINGS.promptLabel })
        .fill(`NIGHT-${name}: add a line to README.md and commit it.`);
    const since = new Date();
    await page.getByRole("button", { name: s.STRINGS.start, exact: true }).click();
    const session = await startedAfter(since);
    await page.close();
    return session;
}

/** Waits for the branch's pull request, merged or only open. */
function pullOf(branch: string, merged: boolean, timeout = 8 * MINUTE): Promise<Pull> {
    return s.eventually(
        `a ${merged ? "merged" : "open"} pull request for ${branch}`,
        timeout,
        async () => {
            const pull = (await github()).pulls.find((entry) => entry.head.ref === branch);
            return pull && (!merged || pull.merged) ? pull : null;
        },
        2_000
    );
}

const notices = (sessionId: string) =>
    prisma.notification.findMany({
        where: { userId: seed.userId, href: { contains: sessionId } },
        select: { type: true, title: true }
    });

function noticeTitled(sessionId: string, words: RegExp) {
    return s.eventually(
        `a notice matching ${words}`,
        3 * MINUTE,
        async () => (await notices(sessionId)).find((notice) => words.test(notice.title)) ?? null,
        2_000
    );
}

/** Nothing asked for the person: no such notice, and no approval left for them. */
async function neverAskedFor(sessionId: string): Promise<void> {
    const all = await notices(sessionId);
    expect(all.filter((notice) => notice.type === "agent.waiting")).toEqual([]);
    expect(all.filter((notice) => /needs you/i.test(notice.title))).toEqual([]);
    expect(await prisma.agentPermissionRequest.count({ where: { sessionId } })).toBe(0);
}

const taskStatus = async (taskId: string) =>
    (await prisma.task.findUnique({ where: { id: taskId }, select: { status: { select: { type: true } } } }))
        ?.status?.type ?? null;

async function mergedOvernight(name: string, session: { id: string; branch: string }): Promise<Night> {
    const pull = await pullOf(session.branch, true);
    expect((await github()).merges.find((entry) => entry.number === pull.number)?.by).toBe("user");
    await noticeTitled(session.id, /pull request merged/i);
    await neverAskedFor(session.id);
    const record = await night(name);
    if (!record) throw new Error(`the model was never asked about NIGHT-${name}`);
    return record;
}

/** N21: the session opened on a phone says in one line how it ended. */
async function breakfast(sessionId: string): Promise<void> {
    const phone = await browser.newContext({
        baseURL: s.BASE_URL,
        storageState: await context.storageState(),
        locale: "en-US",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true
    });
    try {
        const page = await phone.newPage();
        await page.goto(`/polar?session=${sessionId}`);
        const [before, after] = s.text("code.finish.merged").split("{number}");
        const line = page.getByText(new RegExp(`${before}\\d+${after}`)).first();
        await line.waitFor({ state: "visible", timeout: MINUTE });
        await page.screenshot({
            path: join(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", "night-breakfast.png")
        });
    } finally {
        await phone.close();
    }
}

beforeAll(async () => {
    const keyFile = process.env.E2E_GITHUB_APP_KEY;
    if (!keyFile) throw new Error("E2E_GITHUB_APP_KEY is not set: start stub/github-stub.mjs first");
    seed = s.readSeed();
    await anthropicModel();
    mkdirSync(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", { recursive: true });

    // What the screens write when a person connects GitHub and a repository.
    await connectGithubApp({ appId: "100001", pem: readFileSync(keyFile, "utf8") });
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
    const plan = await modelKeys.createModelKey(seed.userId, {
        provider: signinSlug("CLAUDE_CODE_OAUTH_TOKEN"),
        name: "Night Claude plan",
        secret: "sk-ant-oat01-e2e-night-plan-not-a-secret",
        config: {}
    });
    planId = plan.id;
    const space = await createSpace(seed.userId, core.spaceSchema.parse({ name: "Night" }));
    spaceId = space.id;
    listId = space.listId;

    await dashboard();
    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    await (await s.signIn(context, "coder")).close();
    hurrying = setInterval(() => void hurry().catch((caught) => console.warn("hurry:", caught)), 10_000);
}, 10 * MINUTE);

afterEach(async (test) => {
    // A screen the test was still on shows what it was waiting for.
    for (const page of context.pages()) {
        if (test.task.result?.state === "fail")
            await page
                .screenshot({
                    path: join(
                        process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts",
                        `night-${test.task.name.slice(0, 24).replace(/[^a-z0-9]+/gi, "-")}.png`
                    )
                })
                .catch(() => undefined);
        await page.close();
    }
    for (const id of watched.splice(0)) {
        if (test.task.result?.state === "fail") console.log(s.machineSaid(id));
        await s.stopSession(id);
    }
});

afterAll(async () => {
    clearInterval(hurrying);
    const unknown = await github()
        .then((state) => state.unknown)
        .catch(() => []);
    if (unknown.length) console.log("GitHub paths the stub did not know:", [...new Set(unknown)]);
    await browser?.close();
});

describe("a task nobody watches", () => {
    it("N1, N6, N8: a task given to Polar is merged by morning", { timeout: 12 * MINUTE }, async () => {
        const session = await handOver("N1", "merge");
        // The page is closed: from here the test only reads.
        const record = await mergedOvernight("N1", session);
        await s.eventually(
            "the task being done",
            3 * MINUTE,
            async () => ((await taskStatus(session.taskId)) === "done" ? true : null),
            2_000
        );
        expect(await filesOn("main")).toContain("notes/N1.txt");
        // The question was answered for them at once, not after a wait.
        expect(record.results.ask?.text).toContain("Nobody is available");
        expect((record.results.ask?.at ?? 0) - (record.sent.ask ?? 0)).toBeLessThan(MINUTE);
        // A 500 and a 429 on the way, and a goal judged not met before it was.
        expect(record.faults).toEqual(expect.arrayContaining([500, 429]));
        expect(record.judged).toBeGreaterThanOrEqual(2);
        expect(record.results.commit).toBeDefined();
        await breakfast(session.id);
    });

    it("N2: a task that ends in a pull request leaves it open", { timeout: 12 * MINUTE }, async () => {
        const session = await handOver("N2P", "pull");
        const pull = await pullOf(session.branch, false);
        await noticeTitled(session.id, /pull request ready/i);
        expect((await github()).merges.map((entry) => entry.number)).not.toContain(pull.number);
        expect(await taskStatus(session.taskId)).not.toBe("done");
        await neverAskedFor(session.id);
    });

    it("N2: a task that ends on its branch opens no pull request", { timeout: 12 * MINUTE }, async () => {
        const session = await handOver("N2B", "branch");
        await noticeTitled(session.id, /is done/i);
        expect(await filesOn(session.branch)).toContain("notes/N2B.txt");
        expect((await github()).pulls.map((pull) => pull.head.ref)).not.toContain(session.branch);
        await neverAskedFor(session.id);
    });

    it("N3: a task started from the composer is merged", { timeout: 12 * MINUTE }, async () => {
        const session = await compose("N3", "merge", "full");
        await mergedOvernight("N3", session);
    });

    it("N7: what Ask mode does not cover is refused, and does not happen", { timeout: 12 * MINUTE }, async () => {
        const session = await compose("N7", "pull", "ask");
        await pullOf(session.branch, false);
        const record = await night("N7");
        expect(record?.results.risky?.text).toContain("do not cover it");
        expect(Object.keys((await github()).branches)).not.toContain("night-risky-N7");
        await neverAskedFor(session.id);
    });

    it("S5: a task over its person's token limit stops, and leaves what it did", { timeout: 12 * MINUTE }, async () => {
        const session = await handOver("S5", "pull");
        const rule = {
            subjectType: "user",
            subjectId: seed.userId,
            metric: "tokens",
            period: "day",
            amount: 1
        } as const;
        await limits.saveUsageLimit(rule);
        try {
            const goal = await s.eventually("the task stopping", 8 * MINUTE, async () => {
                const row = await prisma.agentSession.findUnique({
                    where: { id: session.id },
                    select: { goal: true }
                });
                const read = row?.goal as { verdict?: string; finish?: { status?: string; reason?: string } } | null;
                return read?.finish?.status === "stopped" ? read : null;
            });
            expect(goal).toMatchObject({ verdict: "usage", finish: { reason: "usage" } });
            // Judged not met, and no other turn was asked for.
            // Over the limit before or right after it was first judged.
            expect((await night("S5"))?.judged ?? 0).toBeLessThanOrEqual(1);
            await pullOf(session.branch, false);
            await noticeTitled(session.id, /needs you/i);
            await expect(s.startSession("Say hello")).rejects.toThrow(/has used/);
        } finally {
            const saved = (await limits.listUsageLimits()).find(
                (entry) => entry.subjectId === seed.userId && entry.metric === "tokens"
            );
            if (saved) await limits.deleteUsageLimit(saved.id);
        }
    });

    it("N10: a turn the provider refused is tried again", { timeout: 15 * MINUTE }, async () => {
        const session = await handOver("N10", "pull");
        await pullOf(session.branch, false, 12 * MINUTE);
        expect((await night("N10"))?.faults).toContain(400);
        await neverAskedFor(session.id);
    });

    it("N11: restarts the dashboard in the middle of a task", { timeout: 15 * MINUTE }, async () => {
        const session = await handOver("N11", "merge");
        await s.eventually(
            "the agent being busy",
            5 * MINUTE,
            async () => (await night("N11"))?.sent.sleep ?? null,
            1_000
        );
        await dashboard();
        await mergedOvernight("N11", session);
    });

    it("N16: a conversation that outgrows the window goes on", { timeout: 15 * MINUTE }, async () => {
        const session = await handOver("N16", "pull");
        await pullOf(session.branch, false, 12 * MINUTE);
        expect((await night("N16"))?.compacted).toBe(true);
        expect(await filesOn(session.branch)).toContain("notes/N16.txt");
        await neverAskedFor(session.id);
    });

    it("N24: a task that takes long does not hold the others", { timeout: 20 * MINUTE }, async () => {
        const slow = await handOver("N24C", "merge");
        const quick = [await handOver("N24A", "merge"), await handOver("N24B", "merge")];
        await Promise.all(quick.map((session) => pullOf(session.branch, true)));
        expect((await github()).pulls.find((pull) => pull.head.ref === slow.branch)?.merged ?? false).toBe(false);
        await pullOf(slow.branch, true, 12 * MINUTE);
        for (const session of [slow, ...quick]) await neverAskedFor(session.id);
    });

    it.each([
        ["codex", null],
        ["polaris-native", "enigma/e2e-model"],
        ["opencode", "enigma/e2e-model"],
        ["gemini", null]
    ])("N23: %s does the whole task alone too", { timeout: 15 * MINUTE }, async (agent, model) => {
        const name = { codex: "N23C", opencode: "N23O", gemini: "N23G" }[agent as string] ?? "N23P";
        if (agent === "gemini") await googleKey();
        const id = await s.startSession(`NIGHT-${name}: add a line to README.md and commit it.`, agent, model, {
            repo: REPO,
            finish: "merge"
        });
        watched.push(id);
        const { branch } = await prisma.agentSession.findUniqueOrThrow({ where: { id }, select: { branch: true } });
        await mergedOvernight(name, { id, branch });
        expect(await filesOn("main")).toContain(`notes/${name}.txt`);
    });

    it("N17: a check that fails once is fixed and the pull request merged", { timeout: 15 * MINUTE }, async () => {
        const session = await handOver("N17", "merge");
        const record = await mergedOvernight("N17", session);
        expect(record.results.fix).toBeDefined();
        expect(await filesOn("main")).not.toContain("night-broken.txt");
    });

    it("N22: a task that was stopped stays stopped", { timeout: 12 * MINUTE }, async () => {
        const session = await handOver("N22", "merge");
        await s.eventually(
            "the agent being busy",
            5 * MINUTE,
            async () => (await night("N22"))?.sent.sleep ?? null,
            1_000
        );
        await s.stopSession(session.id);
        const stoppedAt = Date.now();
        // Quiet for long enough that every sweep would have picked it up.
        await prisma.agentSession.update({
            where: { id: session.id },
            data: { lastEventAt: new Date(stoppedAt - 2 * 60 * MINUTE) }
        });
        await new Promise((resolve) => setTimeout(resolve, 150_000));
        const sent = await read<{ at: number; body: { tools?: unknown[] } }[]>(`${s.STUB_URL}/_e2e/requests`);
        const turns = sent.filter(
            (entry) =>
                entry.at > stoppedAt + 20_000 &&
                Boolean(entry.body?.tools?.length) &&
                JSON.stringify(entry.body).includes("NIGHT-N22")
        );
        expect(turns).toHaveLength(0);
        expect((await github()).pulls.map((pull) => pull.head.ref)).not.toContain(session.branch);
        const row = await prisma.agentSession.findUnique({
            where: { id: session.id },
            select: { state: true }
        });
        expect(row?.state).toBe("stopped");
    });
});
