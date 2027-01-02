/**
 * Polar's Code side reads through the Agents app's own actions, and only after
 * it knows this account may: those actions send somebody without the
 * permission to another page, which a panel beside some other screen must not.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "11111111-1111-4111-8111-111111111111";

const state = {
    held: new Set<string>(),
    listed: 0,
    limit: undefined as number | undefined,
    page: undefined as unknown,
    rows: null as unknown[] | null,
    detailed: 0,
    asked: null as unknown,
    owner: true,
    startedWith: null as unknown,
    issue: null as unknown,
    skills: [] as { name: string; description: string; instructions: string }[],
    stopped: [] as string[],
    full: false,
    stop: null as ((sessionId: string) => Promise<{ error?: string }>) | null,
    hidden: [] as string[],
    over: false
};
const later = vi.hoisted(() => ({ tasks: [] as Promise<unknown>[] }));
vi.mock("next/server", async (importOriginal) => ({
    ...(await importOriginal<typeof import("next/server")>()),
    after: (task: Promise<unknown> | (() => Promise<unknown>)) =>
        later.tasks.push(typeof task === "function" ? task() : task)
}));

const session = {
    id: SESSION,
    title: "Fix the login form",
    repoFullName: "acme/web",
    branch: "polaris/fix-the-login-form",
    state: "working",
    lastEventAt: "2026-10-20T10:00:02.000Z",
    createdAt: "2026-10-20T10:00:00.000Z",
    error: null as string | null
};

const USER = { id: "u1", isAdmin: false } as never;

vi.mock("@/lib/session", () => ({
    userHasManage: async (_user: unknown, permission: string) => state.held.has(permission)
}));
vi.mock("@/lib/agents/session-permissions", () => ({
    pendingPermission: async () => state.asked
}));
vi.mock("@/lib/agents/session-service", () => ({
    getSession: async () => (state.owner ? session : null),
    hideSessionFromPolar: async (sessionId: string) => {
        if (!state.over) return false;
        state.hidden.push(sessionId);
        return true;
    },
    renameSession: async () => true
}));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => `t:${key}`
}));
const contextRow = vi.hoisted(() => ({
    value: null as { contextTokens: number; contextModel: string; contextUsage?: unknown } | null
}));
const queue = vi.hoisted(() => ({
    waiting: [] as { id: string; text: string; at: string; files: number }[],
    edited: [] as string[],
    takenBack: null as string | null
}));
vi.mock("@/lib/agents/session-prompt-queue", () => ({
    listQueuedPrompts: async () => queue.waiting,
    editQueuedPrompt: async (_session: string, id: string, text: string) => {
        queue.edited.push(`${id}:${text}`);
        return id === "00000000-0000-4000-8000-0000000000a1";
    },
    takeBackQueuedPrompt: async () => queue.takenBack
}));
vi.mock("@/lib/agents/model-catalog", () => ({
    getCatalogModel: async (slug: string) =>
        slug === "anthropic/claude-sonnet-4-5" ? { contextTokens: 200_000 } : null
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        // No turn read yet unless a test says one was: no context bar.
        agentSession: {
            findUnique: async () => contextRow.value,
            findMany: async () => [],
            findFirst: async () => ({ state: session.state })
        },
        agentSessionScheduleRun: { findMany: async () => [] },
        agentRepo: {
            findFirst: async ({ where }: { where: { id: string; ownerId: string } }) =>
                where.id === "r1" && where.ownerId === "u1" ? { repoFullName: "acme/web" } : null
        }
    }
}));
vi.mock("@/lib/agents/session-queue", () => ({
    queuePosition: async () => 2
}));
vi.mock("@/lib/agents/session-capacity", () => ({
    sessionCapacity: async () => ({ mine: 3, perAccount: 3, total: 3, totalCeiling: 12 }),
    capacityRefusal: () => (state.full ? "You already have 3 sessions running." : null)
}));
vi.mock("@/lib/polar/skills/store", () => ({
    listSkills: async () => state.skills,
    agentSkills: async (_owner: string, names: string[]) =>
        state.skills.filter((skill) => names.includes(skill.name))
}));
vi.mock("@/lib/github-service", () => ({
    githubAppInstallationToken: async () => "app-token",
    githubApiToken: async () => null,
    readIssue: async (_owner: string, _repo: string, number: number) =>
        number === 42 ? state.issue : null,
    listOpenIssues: async () => [],
    githubAppInstallUrl: async () => "https://github.com/apps/polaris-test/installations/new",
    githubAppIsPublic: async () => true,
    githubAppVisibilityUrl: async () => "https://github.com/settings/apps/polaris-test/advanced"
}));
/** What the person's GitHub reaches, and what connecting a repository does. */
const reach = {
    repos: [] as { id: string; name: string }[],
    asked: [] as unknown[],
    linked: true,
    connected: [] as string[],
    connect: { id: "33333333-3333-4333-8333-333333333333", name: "acme/new" } as Record<
        string,
        unknown
    >
};
vi.mock("@/lib/agents/reachable-repos", () => ({
    reachableRepoPage: async (_owner: string, request: { query: string }) => {
        reach.asked.push(request);
        const query = request.query.trim().toLowerCase();
        return {
            items: reach.repos.filter((repo) => repo.name.toLowerCase().includes(query)),
            next: null
        };
    },
    connectSessionRepo: async (_owner: string, fullName: string) => {
        reach.connected.push(fullName);
        return reach.connect;
    }
}));
vi.mock("@/lib/github-access", () => ({
    githubCredentialsForUser: async () => (reach.linked ? [{ id: "gh" }] : [])
}));
vi.mock("@/lib/agents/agent-readiness", () => ({
    agentOptionsFor: async () => [
        {
            key: "claude:0190c6a0-0000-7000-8000-0000000000a1",
            cli: "claude",
            label: "Claude Code",
            vendor: "Anthropic",
            docs: "",
            readiness: "ready",
            accountId: "0190c6a0-0000-7000-8000-0000000000a1",
            account: "me@example.test",
            mine: true,
            machine: false,
            apiKey: false,
            env: "CLAUDE_CODE_OAUTH_TOKEN",
            missing: []
        },
        {
            key: "opencode",
            cli: "opencode",
            label: "OpenCode",
            vendor: "SST",
            docs: "",
            readiness: "missing",
            accountId: null,
            account: null,
            mine: null,
            machine: false,
            apiKey: false,
            env: null,
            missing: []
        }
    ]
}));
vi.mock("@/lib/polar/access", async (load) => ({
    ...(await load<object>()),
    polarCredentialFor: async () => ({ source: "own" })
}));
vi.mock("@/components/agents/sessions/actions", () => ({
    listSessionsAction: async (limit?: number, page?: unknown) => {
        state.listed += 1;
        state.limit = limit;
        state.page = page;
        return (
            state.rows ?? [
                session,
                {
                    ...session,
                    id: "s2",
                    title: "Review the API",
                    state: "stopped",
                    repoFullName: "",
                    createdAt: "2026-10-19T10:00:00.000Z"
                }
            ]
        );
    },
    sessionChoicesAction: async () => ({
        agents: [],
        repos: [],
        sharedWorkspace: false
    }),
    startSessionAction: async (input: unknown) => {
        state.startedWith = input;
        return { id: "started" };
    },
    promptSessionAction: async () => ({}),
    stopSessionAction: async (sessionId: string) => {
        state.stopped.push(sessionId);
        if (state.stop) return state.stop(sessionId);
        state.over = true;
        return {};
    },
    sessionDetailAction: async () => {
        state.detailed += 1;
        return {
            session,
            messages: [
                {
                    id: "m-1",
                    role: "user",
                    body: "Fix it",
                    authorId: "u1",
                    at: "2026-10-20T10:00:01.000Z"
                }
            ],
            events: [
                { kind: "tool.start", detail: "", subject: "Edit", at: "2026-10-20T10:00:03.000Z" },
                { kind: "session.start", detail: "", subject: "", at: "2026-10-20T10:00:00.500Z" },
                { kind: "made.up", detail: "", subject: "", at: "2026-10-20T10:00:04.000Z" }
            ]
        };
    }
}));

const {
    polarCodeCancel,
    polarCodeChoices,
    polarCodeConnectRepo,
    polarCodeEdit,
    polarCodeOverview,
    polarCodeQueue,
    polarCodeStart,
    polarCodeStartLike,
    repositoryNamed,
    polarCodeThread,
    polarCodeTranscript,
    startSurfaceFor
} = await import("@/lib/polar/code");

const QUEUED = "00000000-0000-4000-8000-0000000000a1";

describe("taking a session out of the Code history", () => {
    const remove = () => polarCodeEdit(USER, { action: "delete", sessionId: SESSION });

    it("stops a live one first, then takes it out", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        expect(await remove()).toEqual({ ok: true });
        expect(state.stopped).toEqual([SESSION]);
        expect(state.hidden).toEqual([SESSION]);
    });

    it("leaves a live one alone without the right to manage", async () => {
        state.held = new Set(["agents.read"]);
        expect(await remove()).toEqual({ ok: false });
        expect(state.stopped).toEqual([]);
    });

    it("answers once the stop is recorded, without waiting on the machine", async () => {
        vi.useFakeTimers();
        try {
            state.held = new Set(["agents.read", "agents.manage"]);
            let teardown = () => {};
            state.stop = () => {
                state.over = true;
                return new Promise((resolve) => (teardown = () => resolve({})));
            };
            const answer = remove();
            await vi.advanceTimersByTimeAsync(3_000);
            expect(await answer).toEqual({ ok: true });
            expect(state.hidden).toEqual([SESSION]);
            teardown();
            await Promise.all(later.tasks);
        } finally {
            vi.useRealTimers();
        }
    });

    it("still takes it out when the stop is recorded and the teardown then throws", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        state.stop = async () => {
            state.over = true;
            throw new Error("push failed");
        };
        expect(await remove()).toEqual({ ok: true });
        expect(state.hidden).toEqual([SESSION]);
    });

    it("keeps it when the stop was refused", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        state.stop = async () => ({ error: "gone" });
        expect(await remove()).toEqual({ ok: false });
        expect(state.hidden).toEqual([]);
    });
});

describe("the message queue", () => {
    beforeEach(() => {
        queue.waiting = [];
        queue.edited = [];
        queue.takenBack = null;
    });

    it("shows what waits to the person who may steer, and to nobody else", async () => {
        queue.waiting = [
            { id: QUEUED, text: "then add tests", at: "2026-10-20T10:00:05.000Z", files: 0 }
        ];
        state.held = new Set(["agents.read", "agents.manage"]);
        expect((await polarCodeThread(USER, SESSION))?.waiting).toEqual(queue.waiting);
        state.held = new Set(["agents.read"]);
        expect((await polarCodeThread(USER, SESSION))?.waiting).toEqual([]);
    });

    it("edits a waiting message and says when it already went", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        expect(
            await polarCodeQueue(USER, {
                action: "edit",
                sessionId: SESSION,
                id: QUEUED,
                text: " new words "
            })
        ).toEqual({});
        expect(queue.edited).toEqual([`${QUEUED}:new words`]);
        expect(
            await polarCodeQueue(USER, {
                action: "edit",
                sessionId: SESSION,
                id: "00000000-0000-4000-8000-0000000000b2",
                text: "late"
            })
        ).toEqual({ gone: true });
    });

    it("takes a message back with its words, for the reply box", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        queue.takenBack = "then add tests";
        expect(
            await polarCodeQueue(USER, { action: "remove", sessionId: SESSION, id: QUEUED })
        ).toEqual({
            text: "then add tests"
        });
        queue.takenBack = null;
        expect(
            await polarCodeQueue(USER, { action: "remove", sessionId: SESSION, id: QUEUED })
        ).toEqual({
            gone: true
        });
    });

    it("refuses a reader, a malformed change and somebody else's session", async () => {
        state.held = new Set(["agents.read"]);
        expect(
            await polarCodeQueue(USER, { action: "remove", sessionId: SESSION, id: QUEUED })
        ).toEqual({
            error: "t:code.noAccess"
        });
        state.held = new Set(["agents.read", "agents.manage"]);
        expect(
            await polarCodeQueue(USER, { action: "remove", sessionId: "nope", id: QUEUED })
        ).toEqual({
            error: "t:code.queue.invalid"
        });
        state.owner = false;
        expect(
            await polarCodeQueue(USER, { action: "remove", sessionId: SESSION, id: QUEUED })
        ).toEqual({
            error: "t:code.queue.invalid"
        });
        state.owner = true;
    });
});

describe("the transcript download", () => {
    it("is the thread as Markdown or JSONL, for whoever can read the session", async () => {
        state.held = new Set(["agents.read"]);
        const md = await polarCodeTranscript(USER, SESSION, "md");
        expect(md?.name).toMatch(/^fix-the-login-form-11111111\.md$/);
        expect(md?.body).toContain("Fix it");
        const jsonl = await polarCodeTranscript(USER, SESSION, "jsonl");
        const lines = jsonl?.body.trimEnd().split("\n") ?? [];
        expect(JSON.parse(lines[0]!)).toMatchObject({ type: "session", id: SESSION });
        expect(
            lines.slice(1).some((line) => (JSON.parse(line) as { text: string }).text === "Fix it")
        ).toBe(true);
    });

    it("is nothing for somebody who cannot read Code sessions", async () => {
        state.held = new Set();
        expect(await polarCodeTranscript(USER, SESSION, "md")).toBeNull();
    });
});

beforeEach(() => {
    state.held = new Set();
    state.listed = 0;
    state.detailed = 0;
    state.rows = null;
    state.page = undefined;
    state.asked = null;
    state.owner = true;
    state.startedWith = null;
    state.stopped = [];
    state.full = false;
    state.stop = null;
    state.hidden = [];
    state.over = false;
    later.tasks = [];
    session.state = "working";
    state.issue = {
        number: 42,
        title: "Login fails",
        labels: [],
        body: "It fails.",
        state: "open"
    };
    state.skills = [
        { name: "tdd", description: "Tests first", instructions: "Write the test first." }
    ];
});

/** A finished session `minutes` after the first, on the same repository. */
function at(index: number, title = `Task ${index}`) {
    const minute = String(index).padStart(2, "0");
    return {
        ...session,
        id: `00000000-0000-4000-8000-0000000000${minute}`,
        title,
        state: "stopped",
        createdAt: `2026-10-20T10:${minute}:00.000Z`
    };
}

describe("polarCodeOverview", () => {
    it("answers none and asks Agents nothing for an account without it", async () => {
        expect(await polarCodeOverview(USER)).toEqual({
            access: "none",
            sessions: [],
            next: null
        });
        expect(state.listed).toBe(0);
    });

    it("lists the sessions, labeled, for somebody who can read them", async () => {
        state.held.add("agents.read");
        const overview = await polarCodeOverview(USER);
        expect(overview.access).toBe("read");
        expect(overview.sessions).toHaveLength(2);
        expect(overview.sessions[0]).toMatchObject({
            id: SESSION,
            repo: "acme/web",
            live: true,
            stateLabel: "t:labels.sessionState.working"
        });
        expect(overview.sessions[1]).toMatchObject({ live: false, repo: "" });
        expect(overview.next).toBeNull();
    });

    it("asks for this person's own sessions only, a page and one more", async () => {
        state.held.add("agents.read");
        await polarCodeOverview(USER);
        expect(state.page).toEqual({ mine: true, polar: true });
        expect(state.limit).toBe(21);
    });

    it("lists a task started again once, by its newest session", async () => {
        state.held.add("agents.read");
        // Newest first, as the Agents list answers.
        state.rows = [at(3, "Fix the login form"), at(2, "Other"), at(1, " fix the  login form ")];
        const overview = await polarCodeOverview(USER);
        expect(overview.sessions.map((row) => row.id)).toEqual([at(3).id, at(2).id]);
    });

    it("says where the next page starts, from the last session read", async () => {
        state.held.add("agents.read");
        // 21 rows: a full page and one more. The page's last two are the same task.
        state.rows = Array.from({ length: 21 }, (_, index) =>
            at(40 - index, index >= 18 ? "Same task" : `Task ${index}`)
        );
        const first = await polarCodeOverview(USER);
        expect(first.sessions).toHaveLength(19);
        expect(first.next).toBe(`${at(21).createdAt}_${at(21).id}`);
        await polarCodeOverview(USER, first.next);
        expect(state.page).toEqual({ mine: true, polar: true, after: first.next });
    });

    it("says manage for somebody who can start sessions", async () => {
        state.held.add("agents.manage");
        expect((await polarCodeOverview(USER)).access).toBe("manage");
    });
});

describe("polarCodeThread", () => {
    it("is null and asks Agents nothing without the permission", async () => {
        expect(await polarCodeThread(USER, SESSION)).toBeNull();
        expect(state.detailed).toBe(0);
    });

    it("merges messages and events in time order, in the reader's words", async () => {
        state.held.add("agents.read");
        const thread = await polarCodeThread(USER, SESSION);
        expect(thread?.entries.map((entry) => entry.text)).toEqual([
            "t:session.events.sessionStart",
            "Fix it",
            "t:session.events.toolStart",
            // An event this build has no words for shows as itself.
            "made.up"
        ]);
        // A tool line with no detail names the tool.
        expect(thread?.entries[2]?.detail).toBe("Edit");
        expect(thread?.error).toBeNull();
        expect(thread?.permission).toBeNull();
    });

    it("says how full the agent's context is, against its model's window", async () => {
        state.held.add("agents.read");
        contextRow.value = { contextTokens: 50_000, contextModel: "claude-sonnet-4-5-20250929" };
        expect((await polarCodeThread(USER, SESSION))?.context).toEqual({
            used: 50_000,
            window: 200_000,
            parts: null
        });
        // Split by kind, the percentage counts the input side as Claude Code does.
        contextRow.value = {
            contextTokens: 50_000,
            contextModel: "claude-sonnet-4-5-20250929",
            contextUsage: { input: 1000, cacheRead: 40_000, cacheWrite: 5000, output: 4000 }
        };
        const thread = await polarCodeThread(USER, SESSION);
        expect(thread?.context).toEqual({
            used: 46_000,
            window: 200_000,
            parts: { input: 1000, cacheRead: 40_000, cacheWrite: 5000, output: 4000 }
        });
        expect(thread?.model).toBe("claude-sonnet-4-5-20250929");
        // A model the catalog does not know has no window to measure against.
        contextRow.value = { contextTokens: 50_000, contextModel: "made-up" };
        expect((await polarCodeThread(USER, SESSION))?.context).toBeNull();
        contextRow.value = null;
    });

    it("carries the agent's waiting question to the person who started it, and to nobody else", async () => {
        const asked = {
            id: "q1",
            tool: "Bash",
            detail: "npm test",
            at: "2026-10-20T10:00:05.000Z"
        };
        state.asked = asked;
        state.held.add("agents.read");
        expect((await polarCodeThread(USER, SESSION))?.permission).toBeNull();
        state.held.add("agents.manage");
        expect((await polarCodeThread(USER, SESSION))?.permission).toEqual(asked);
        state.owner = false;
        expect((await polarCodeThread(USER, SESSION))?.permission).toBeNull();
    });
});

describe("polarCodeThread queued", () => {
    it("says why a queued session waits and where it stands, to whoever may steer it", async () => {
        session.state = "queued";
        state.full = true;
        state.held.add("agents.read");
        expect((await polarCodeThread(USER, SESSION))?.queued).toBeNull();
        state.held.add("agents.manage");
        expect((await polarCodeThread(USER, SESSION))?.queued).toEqual({
            reason: "You already have 3 sessions running.",
            position: 2
        });
        // Nothing full any more: still waiting on the next sweep, no reason given.
        state.full = false;
        expect((await polarCodeThread(USER, SESSION))?.queued).toEqual({
            reason: null,
            position: 2
        });
    });

    it("is null for a session that has started", async () => {
        state.held.add("agents.read");
        state.held.add("agents.manage");
        expect((await polarCodeThread(USER, SESSION))?.queued).toBeNull();
    });
});

describe("polarCodeCancel", () => {
    it("refuses somebody who cannot steer sessions, and cancels nothing", async () => {
        state.held.add("agents.read");
        expect(await polarCodeCancel(USER, { sessionId: SESSION })).toEqual({
            error: "t:code.noAccess"
        });
        expect(state.stopped).toEqual([]);
    });

    it("cancels the session named, and reads a body that is not one as no session", async () => {
        state.held.add("agents.manage");
        expect(await polarCodeCancel(USER, { sessionId: SESSION })).toEqual({});
        await polarCodeCancel(USER, { sessionId: "not-an-id" });
        await polarCodeCancel(USER, null);
        expect(state.stopped).toEqual([SESSION, "", ""]);
    });
});

describe("polarCodeStartLike", () => {
    const PLAN = "0190c6a0-0000-7000-8000-0000000000a1";
    const REPO = "22222222-2222-4222-8222-222222222222";
    const like = {
        repoId: REPO,
        cli: "claude",
        command: null,
        accountId: PLAN,
        useMachineLogin: false,
        modelChoice: { provider: "anthropic", model: "claude-opus-4-1", payer: null },
        place: "local",
        hostId: null,
        runnerId: null
    };

    it("starts a session like the one on screen, with no first message", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        reach.repos = [{ id: REPO, name: "acme/web" }];
        state.startedWith = null;
        Object.assign(session, like);
        try {
            expect(
                await polarCodeStartLike(USER, {
                    from: SESSION,
                    title: "Fix the docs",
                    repository: null
                })
            ).toEqual({
                id: "started"
            });
            expect(state.startedWith).toMatchObject({
                repoId: REPO,
                title: "Fix the docs",
                cli: "claude",
                accountId: PLAN,
                useMachineLogin: false,
                modelChoice: { provider: "anthropic", model: "claude-opus-4-1" },
                prompt: ""
            });
            // A repository not among the person's starts nothing.
            state.startedWith = null;
            expect(
                await polarCodeStartLike(USER, {
                    from: SESSION,
                    title: "X",
                    repository: "acme/nowhere"
                })
            ).toEqual({
                error: "no_repository"
            });
            expect(state.startedWith).toBeNull();
        } finally {
            for (const key of Object.keys(like)) delete (session as Record<string, unknown>)[key];
            reach.repos = [];
        }
    });

    it("finds a named repository by searching everything the person reaches", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        state.startedWith = null;
        reach.repos = [{ id: REPO, name: "acme/web" }];
        reach.asked = [];
        Object.assign(session, like);
        try {
            expect(
                await polarCodeStartLike(USER, {
                    from: SESSION,
                    title: "X",
                    repository: " acme/web "
                })
            ).toEqual({
                id: "started"
            });
            expect(reach.asked).toMatchObject([{ query: "acme/web" }]);
            expect(state.startedWith).toMatchObject({ repoId: REPO });
        } finally {
            for (const key of Object.keys(like)) delete (session as Record<string, unknown>)[key];
            reach.repos = [];
        }
    });

    it("matches a spoken repository by its full name or its own name", () => {
        const repos = [{ name: "acme/web" }, { name: "acme/api" }];
        expect(repositoryNamed(repos, " Acme/API ")).toBe(repos[1]);
        expect(repositoryNamed(repos, "web")).toBe(repos[0]);
        expect(repositoryNamed(repos, "acme")).toBeNull();
        expect(repositoryNamed(repos, "")).toBeNull();
    });
});

describe("polarCodeStart", () => {
    const PLAN = "0190c6a0-0000-7000-8000-0000000000a1";

    it("resolves the engine from the person's own source and ignores a tool the client named", async () => {
        state.held.add("agents.manage");
        expect(
            await polarCodeStart(USER, {
                prompt: "x",
                cli: "cursor",
                accountId: null,
                pick: { source: `account:${PLAN}`, provider: "anthropic", model: "claude-opus-4-1" }
            })
        ).toEqual({ id: "started" });
        expect(state.startedWith).toMatchObject({
            cli: "claude",
            accountId: PLAN,
            useMachineLogin: false,
            modelChoice: { provider: "anthropic", model: "claude-opus-4-1", payer: null }
        });
    });

    it("runs Polar's own keys on Polaris's own agent when it is picked, on the model through Polar's provider", async () => {
        state.held.add("agents.manage");
        await polarCodeStart(USER, {
            prompt: "x",
            engine: "polaris-native",
            pick: {
                source: "polar:openrouter",
                provider: "openrouter",
                model: "anthropic/claude-opus"
            }
        });
        // The model is called through Polaris with the session's token, so
        // nothing signs the agent in.
        expect(state.startedWith).toMatchObject({
            cli: "polaris-native",
            accountId: null,
            useMachineLogin: false,
            modelChoice: { provider: "openrouter", model: "anthropic/claude-opus" }
        });
    });

    it("runs Polar's own keys on Polar's native agent, with the key Polar resolves", async () => {
        state.held.add("agents.manage");
        await polarCodeStart(USER, {
            prompt: "x",
            pick: {
                source: "polar:openrouter",
                provider: "openrouter",
                model: "anthropic/claude-opus"
            }
        });
        expect(state.startedWith).toMatchObject({
            cli: "polaris-native",
            modelChoice: { provider: "openrouter", model: "anthropic/claude-opus", payer: "own" }
        });
    });

    it("refuses a pick that is not this person's or does not validate", async () => {
        state.held.add("agents.manage");
        state.startedWith = null;
        expect(
            await polarCodeStart(USER, { prompt: "x", pick: { source: "account:someone-else" } })
        ).toEqual({
            error: "t:code.noSource"
        });
        expect(await polarCodeStart(USER, { prompt: "x", pick: { source: 42 } })).toEqual({
            error: "t:code.noSource"
        });
        expect(state.startedWith).toBeNull();
    });

    it("reads a start sent the old way as the source it meant", async () => {
        state.held.add("agents.manage");
        await polarCodeStart(USER, {
            prompt: "x",
            cli: "opencode",
            accountId: PLAN,
            useMachineLogin: false
        });
        expect(state.startedWith).toMatchObject({ cli: "claude", accountId: PLAN });
    });

    it("refuses, in words, somebody who can only read sessions", async () => {
        state.held.add("agents.read");
        expect(await polarCodeStart(USER, {})).toEqual({ error: "t:code.noAccess" });
    });

    it("hands the body to the Agents start action for somebody who can manage", async () => {
        state.held.add("agents.manage");
        expect(await polarCodeStart(USER, {})).toEqual({ id: "started" });
    });

    it("reads the issue and the skill itself and starts with them in the first prompt", async () => {
        state.held.add("agents.manage");
        const answer = await polarCodeStart(USER, {
            repoId: "r1",
            prompt: "Fix it",
            issueNumber: 42,
            skill: "tdd"
        });
        expect(answer).toEqual({ id: "started" });
        const prompt = (state.startedWith as { prompt: string }).prompt;
        expect(prompt.split(String.fromCharCode(10))[0]).toBe("Fix it");
        expect(prompt).toContain("Write the test first.");
        expect(prompt).toContain("Work on issue #42 in acme/web: Login fails");
        expect(prompt).toContain("It fails.");
    });

    it("says so, and starts nothing, when the issue or the skill cannot be had", async () => {
        state.held.add("agents.manage");
        expect(await polarCodeStart(USER, { repoId: "r1", prompt: "x", issueNumber: 7 })).toEqual({
            error: "t:code.issueGone"
        });
        // Another person's repository reads as no issue at all.
        expect(await polarCodeStart(USER, { repoId: "r2", prompt: "x", issueNumber: 42 })).toEqual({
            error: "t:code.issueGone"
        });
        expect(await polarCodeStart(USER, { prompt: "x", skill: "gone" })).toEqual({
            error: "t:code.skillGone"
        });
        expect(state.startedWith).toBeNull();
    });
});

describe("polarCodeChoices", () => {
    it("is nothing for somebody who can only read sessions", async () => {
        state.held.add("agents.read");
        expect(await polarCodeChoices(USER)).toBeNull();
    });

    it("carries the App's install page, for adding repositories", async () => {
        state.held.add("agents.manage");
        expect(await polarCodeChoices(USER)).toMatchObject({
            skills: [{ name: "tdd", description: "Tests first" }],
            repos: [],
            installUrl: "https://github.com/apps/polaris-test/installations/new",
            githubConnected: true
        });
    });

    it("lists every repository the person's GitHub reaches, and says when none is linked", async () => {
        state.held.add("agents.manage");
        reach.repos = [{ id: "github:acme/new", name: "acme/new" }];
        reach.linked = false;
        try {
            expect(await polarCodeChoices(USER)).toMatchObject({
                repos: [{ id: "github:acme/new", name: "acme/new" }],
                reposNext: null,
                githubConnected: false
            });
        } finally {
            reach.repos = [];
            reach.linked = true;
        }
    });
});

describe("polarCodeConnectRepo", () => {
    beforeEach(() => {
        reach.connected = [];
        reach.connect = { id: "33333333-3333-4333-8333-333333333333", name: "acme/new" };
    });

    it("sets up a repository picked from GitHub, for somebody who may start sessions", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        expect(await polarCodeConnectRepo(USER, { fullName: "acme/new" })).toEqual({
            id: "33333333-3333-4333-8333-333333333333",
            name: "acme/new"
        });
        expect(reach.connected).toEqual(["acme/new"]);
    });

    it("refuses a reader, a malformed name, and says why GitHub would not", async () => {
        state.held = new Set(["agents.read"]);
        expect(await polarCodeConnectRepo(USER, { fullName: "acme/new" })).toEqual({
            error: "t:code.noAccess"
        });
        state.held = new Set(["agents.read", "agents.manage"]);
        expect(await polarCodeConnectRepo(USER, { fullName: "not a repo" })).toEqual({
            error: "t:text.pickRepository"
        });
        reach.connect = { kind: "unreachable" };
        expect(await polarCodeConnectRepo(USER, { fullName: "acme/gone" })).toEqual({
            error: "t:errors.unreachableRepo"
        });
        reach.connect = { kind: "unchecked" };
        expect(await polarCodeConnectRepo(USER, { fullName: "acme/gone" })).toEqual({
            error: "t:errors.accessUnchecked"
        });
        const gap = {
            kind: "repo-not-selected",
            owner: "acme",
            repository: "acme/gone",
            url: "https://github.test"
        };
        reach.connect = { kind: "gap", gap };
        expect(await polarCodeConnectRepo(USER, { fullName: "acme/gone" })).toEqual({
            error: "t:errors.githubRepoNotSelected",
            githubGap: gap
        });
        expect(reach.connected).toEqual(["acme/gone", "acme/gone", "acme/gone"]);
    });

    it("sets up a repository a start names by its GitHub reference, then starts on its row", async () => {
        state.held = new Set(["agents.read", "agents.manage"]);
        state.startedWith = null;
        await polarCodeStart(USER, { prompt: "Fix it", repoId: "github:acme/new" });
        expect(reach.connected).toEqual(["acme/new"]);
        expect(state.startedWith).toMatchObject({ repoId: "33333333-3333-4333-8333-333333333333" });
    });
});

describe("startSurfaceFor", () => {
    it("answers in Chat where it was picked and the agent can be driven there", () => {
        expect(startSurfaceFor("gemini", "host", "chat")).toBe("chat");
        expect(startSurfaceFor("claude", "local", "chat")).toBe("chat");
    });

    it("keeps a Chat pick in the terminal for an agent with no Chat, or on a computer", () => {
        expect(startSurfaceFor("custom", "host", "chat")).toBe("terminal");
        expect(startSurfaceFor("claude", "computer", "chat")).toBe("terminal");
    });

    it("moves a Terminal pick to Chat only for an agent whose terminal and Chat share one conversation", () => {
        expect(startSurfaceFor("claude", "host", "terminal")).toBe("chat");
        expect(startSurfaceFor("codex", "local", "terminal")).toBe("chat");
        expect(startSurfaceFor("gemini", "host", "terminal")).toBe("terminal");
        // Its terminal loses a first prompt typed before it is ready to read.
        expect(startSurfaceFor("opencode", "local", "terminal")).toBe("chat");
        expect(startSurfaceFor("opencode", "computer", "terminal")).toBe("terminal");
        expect(startSurfaceFor("claude", "computer", "terminal")).toBe("terminal");
    });
});
