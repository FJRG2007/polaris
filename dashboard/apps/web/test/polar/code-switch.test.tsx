// @vitest-environment jsdom
/**
 * The Chat / Code switch: Code is switched off, with the reason, for an account
 * that cannot open Agents; a reader follows sessions without starting one; and
 * sending a task starts it through Polar's Code start route, from Chat's own
 * composer, and opens it as a thread; a voice call opens only on a live session
 * the person may steer.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetThreads } from "@/lib/polar/thread-cache";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { accountSourceKey, codeSourcesFor } from "@/lib/polar/agents/code-sources";

const started: unknown[] = [];

/** A Claude subscription linked on Account > AI keys: Claude Code runs it. */
const PLAN = "0190c6a0-0000-7000-8000-0000000000a1";
const AGENTS = [
    {
        key: `claude:${PLAN}`,
        cli: "claude",
        label: "Claude Code",
        vendor: "Anthropic",
        docs: "",
        readiness: "ready" as const,
        accountId: PLAN,
        account: "me@example.test",
        mine: true,
        machine: false,
        apiKey: false,
        env: "CLAUDE_CODE_OAUTH_TOKEN",
        missing: []
    }
];

const CHOICES = {
    sharedWorkspace: false,
    installUrl: "https://github.com/apps/polaris-test/installations/new",
    repos: [{ id: "22222222-2222-4222-8222-222222222222", name: "acme/web" }],
    hosts: [],
    agents: AGENTS,
    code: {
        sources: codeSourcesFor(AGENTS),
        personas: [],
        polarPolicy: { models: [], modelPolicy: "preferred" }
    }
};

function answer(value: unknown): Response {
    return new Response(JSON.stringify({ value }), { status: 200 });
}

// /config opens the settings through the router.
vi.mock("@/components/agents/sessions/actions", () => ({
    sessionTurnsAction: async () => ({ ok: false, error: "invalid" }),
    stepSessionTurnAction: async () => ({ ok: false, error: "invalid" }),
    forkSessionAction: async () => ({ ok: false, error: "invalid" })
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/polar",
    useRouter: () => ({ push: () => undefined })
}));
vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    )
}));

// The call records from the microphone, which jsdom has none of.
vi.mock("@/app/(app)/chat/voice-recorder", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    canRecord: () => true
}));

const { codeBlocks, PolarCodeView, PolarModeSwitch, titleFromPrompt, usePolarCode } =
    await import("@/components/polar/polar-code");

let access: "none" | "read" | "manage" = "none";

/** Chat's microphone as Polar's chat lends it to Code. */
const KIT = {
    voice: { dictation: true, speech: false, transcribers: [], transcriber: null },
    payer: null,
    onTranscriber: () => undefined,
    isAdmin: false
};
let thread: unknown = null;

/** The switch, the history's rows as the sidebar offers them, and the side on screen. */
const PROVIDERS = [
    {
        provider: "anthropic",
        name: "Anthropic",
        payers: ["own" as const],
        models: [{ provider: "anthropic", model: "claude-sonnet", name: "Claude Sonnet", reasoning: true }]
    }
];
const polarTasks: unknown[] = [];

function Harness() {
    const code = usePolarCode();
    return (
        <>
            <PolarModeSwitch code={code} />
            <ul>
                {(code.history.rows ?? []).map((row) => (
                    <li key={row.id}>
                        <button type="button" onClick={() => code.open(row.id)}>
                            {row.title}
                        </button>
                    </li>
                ))}
            </ul>
            {code.mode === "code" ? (
                <PolarCodeView
                    code={code}
                    fullPage={false}
                    avatar={null}
                    voiceKit={KIT}
                    providers={PROVIDERS}
                    onPolarTask={(task) => polarTasks.push(task)}
                />
            ) : (
                <p>chat-view</p>
            )}
        </>
    );
}

beforeEach(() => {
    forgetThreads();
    started.length = 0;
    thread = null;
    // jsdom lays nothing out, so it has no scrolling to do.
    Element.prototype.scrollIntoView = () => undefined;
    // This environment has no storage of its own; the switch's memory needs one.
    for (const name of ["localStorage", "sessionStorage"]) {
        const stored = new Map<string, string>();
        vi.stubGlobal(name, {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => void stored.set(key, value),
            removeItem: (key: string) => void stored.delete(key),
            clear: () => stored.clear()
        });
    }
    // These follow a coding agent's session; Polar's own answers are tested on their
    // own. Kept as it was before Code was model-first: read as the subscription.
    window.localStorage.setItem("polar.code.agent", "tool:claude");
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
            if (url.startsWith("/api/polar/code/thread")) return answer(thread);
            if (url.startsWith("/api/polar/code/choices")) return answer(CHOICES);
            if (url.startsWith("/api/polar/code/start")) {
                started.push(JSON.parse(String(init?.body)));
                return answer({ id: "33333333-3333-4333-8333-333333333333" });
            }
            if (url.startsWith("/api/polar/code/prompt")) return answer({});
            return answer({ access, sessions: [], next: null });
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("titleFromPrompt", () => {
    it("takes the first line and cuts it to the title's bound", () => {
        expect(titleFromPrompt("  Fix the login form\nand its tests")).toBe("Fix the login form");
        const long = titleFromPrompt("x".repeat(200));
        expect(long.length).toBeLessThanOrEqual(80);
        expect(long.endsWith("...")).toBe(true);
    });

    it("names a prompt that opens with a pasted table by its words, not its border", () => {
        const prompt = "┌──────┬──────┐\n│ Name │ Fix  │\n└──────┴──────┘\nFix the overflow in this table";
        expect(titleFromPrompt(prompt)).toBe("Fix the overflow in this table");
    });
});

describe("the Chat / Code switch", () => {
    it("keeps Code switched off, with the reason, without Agents", async () => {
        access = "none";
        render(<Harness />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(true));
        expect(codeOption.getAttribute("title")).toMatch(/cannot open Agents/);
        expect(screen.getByText("chat-view")).toBeTruthy();
    });

    it("starts a session through the Code start route, Enigma on", async () => {
        access = "manage";
        render(<Harness />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(codeOption);
        const box = await screen.findByRole("textbox", { name: "Task for the agent" });
        await screen.findByRole("button", { name: /^Where the agent works: acme\/web/ });
        fireEvent.change(box, { target: { value: "Fix the login form\nwith tests" } });
        const send = screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(started[0]).toMatchObject({
            repoId: "22222222-2222-4222-8222-222222222222",
            title: "Fix the login form",
            // The source and model, never the tool: the server resolves that.
            pick: { source: accountSourceKey(PLAN), model: null },
            prompt: "Fix the login form\nwith tests",
            enigma: { enabled: true }
        });
        // The new session opens in the thread, which reads it.
        await waitFor(() =>
            expect(
                vi
                    .mocked(fetch)
                    .mock.calls.some(([url]) =>
                        String(url).includes("33333333-3333-4333-8333-333333333333")
                    )
            ).toBe(true)
        );
    });

    it("answers on Automatic by default, as Chat does, about the picked repository, starting nothing", async () => {
        access = "manage";
        polarTasks.length = 0;
        window.localStorage.removeItem("polar.code.agent");
        render(<Harness />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(codeOption);
        const box = await screen.findByRole("textbox", { name: "Task for the agent" });
        await screen.findByRole("button", { name: /^Model: Automatic/ });
        await screen.findByRole("button", { name: /^Where the agent works: acme\/web/ });
        fireEvent.change(box, { target: { value: "What does the login form validate?" } });
        const send = screen.getByRole("button", { name: "Send (Enter)" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        expect(polarTasks).toEqual([
            {
                text: "What does the login form validate?",
                // Not the first model listed: a key may have no credit for it.
                choice: expect.objectContaining({ provider: "auto", model: "auto" }),
                code: { repo: "acme/web", branch: "" }
            }
        ]);
        expect(started).toHaveLength(0);
    });

    it("lets a reader follow sessions but not start one", async () => {
        access = "read";
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        expect(await screen.findByText(/needs permission to manage Agents/)).toBeTruthy();
        const box = screen.getByRole("textbox", {
            name: "Task for the agent"
        }) as HTMLTextAreaElement;
        expect(box.disabled).toBe(true);
    });

    it("keeps No repository picked across a reload", async () => {
        access = "manage";
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        const trigger = await screen.findByRole("button", { name: /^Where the agent works: acme.web/ });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: /No repository/ }));
        await screen.findByRole("button", { name: /^Where the agent works: No repository/ });
        cleanup();
        render(<Harness />, { wrapper: MessagesWrapper });
        expect(await screen.findByRole("button", { name: /^Where the agent works: No repository/ })).toBeTruthy();
        expect(screen.queryByRole("button", { name: /^Where the agent works: acme.web/ })).toBeNull();
    });

    it("starts a session with no repository once No repository is picked", async () => {
        access = "manage";
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        const trigger = await screen.findByRole("button", { name: /^Where the agent works: acme.web/ });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: /No repository/ }));
        await screen.findByRole("button", { name: /^Where the agent works: No repository/ });
        const box = await screen.findByRole("textbox", { name: "Task for the agent" });
        fireEvent.change(box, { target: { value: "Write a scratch script" } });
        const send = screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(started[0]).toMatchObject({ repoId: null, baseRef: "", issueNumber: null });
    });

    it("tells Polar a task has no repository when No repository is picked", async () => {
        access = "manage";
        polarTasks.length = 0;
        window.localStorage.removeItem("polar.code.agent");
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        await screen.findByRole("button", { name: /^Model: Automatic/ });
        const trigger = await screen.findByRole("button", { name: /^Where the agent works: acme.web/ });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: /No repository/ }));
        await screen.findByRole("button", { name: /^Where the agent works: No repository/ });
        const box = await screen.findByRole("textbox", { name: "Task for the agent" });
        fireEvent.change(box, { target: { value: "Write a scratch script" } });
        const send = screen.getByRole("button", { name: "Send (Enter)" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        // Not null: that is a plain chat, and the model picked a repository itself.
        expect(polarTasks).toEqual([
            expect.objectContaining({ text: "Write a scratch script", code: { repo: null, branch: "" } })
        ]);
        expect(started).toHaveLength(0);
    });

    it("starts on the first repository when the one picked last is gone", async () => {
        access = "manage";
        window.localStorage.setItem("polar.mode", "code");
        window.localStorage.setItem("polar.code.repo", "99999999-9999-4999-8999-999999999999");
        render(<Harness />, { wrapper: MessagesWrapper });
        expect(await screen.findByRole("button", { name: /^Where the agent works: acme.web/ })).toBeTruthy();
    });

    it("does not say the agent is getting ready on a session that ended", async () => {
        access = "manage";
        const row = {
            id: "33333333-3333-4333-8333-333333333333",
            title: "Fix the login form",
            repo: "acme/web",
            branch: "",
            state: "stopped",
            stateLabel: "Stopped",
            live: false,
            createdAt: "2026-01-01T00:00:00.000Z"
        };
        thread = { session: row, entries: [], error: null };
        vi.mocked(fetch).mockImplementation(async (url) => {
            if (String(url).startsWith("/api/polar/code/thread")) return answer(thread);
            if (String(url).startsWith("/api/polar/code/choices")) return answer(CHOICES);
            return answer({ access, sessions: [row], next: null });
        });
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        expect(await screen.findByText(/This session has ended/)).toBeTruthy();
        expect(screen.queryByText(/getting its machine ready/)).toBeNull();
    });

    it("does not call a session gone when its first read fails, and tries again", async () => {
        access = "manage";
        const row = {
            id: "33333333-3333-4333-8333-333333333333",
            title: "Fix the login form",
            repo: "acme/web",
            branch: "",
            state: "stopped",
            stateLabel: "Stopped",
            live: false,
            createdAt: "2026-01-01T00:00:00.000Z"
        };
        let fail = true;
        vi.mocked(fetch).mockImplementation(async (url) => {
            if (String(url).startsWith("/api/polar/code/thread"))
                return fail
                    ? new Response("", { status: 500 })
                    : answer({ session: row, entries: [], error: null });
            if (String(url).startsWith("/api/polar/code/choices")) return answer(CHOICES);
            return answer({ access, sessions: [row], next: null });
        });
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        expect(await screen.findByText("Couldn't load this session.")).toBeTruthy();
        expect(screen.queryByText(/no longer available/)).toBeNull();
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(await screen.findByText(/This session has ended/)).toBeTruthy();
    });

    it("does not call somebody a reader before their access is known", async () => {
        vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => undefined));
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        expect(await screen.findByRole("textbox", { name: "Task for the agent" })).toBeTruthy();
        expect(screen.queryByText(/needs permission to manage Agents/)).toBeNull();
    });
});

describe("codeBlocks", () => {
    const entry = (type: "message" | "event", text: string) => ({
        at: "2026-10-20T10:00:00.000Z",
        type,
        role: type === "message" ? "user" : "tool.start",
        text,
        detail: ""
    });

    it("keeps each message apart and folds the steps between two of them", () => {
        const blocks = codeBlocks([
            entry("event", "Started"),
            entry("message", "Fix it"),
            entry("event", "Edit"),
            entry("event", "Bash"),
            entry("message", "Done")
        ]);
        expect(blocks.map((block) => block.kind)).toEqual(["work", "message", "work", "message"]);
        expect(blocks[2]).toMatchObject({ entries: [{ text: "Edit" }, { text: "Bash" }] });
    });

    it("is empty for a thread with nothing in it", () => {
        expect(codeBlocks([])).toEqual([]);
    });
});

describe("the Code thread", () => {
    it("draws the session as a chat: bubbles, and its steps between them", async () => {
        access = "manage";
        const row = {
            id: "33333333-3333-4333-8333-333333333333",
            title: "Fix the login form",
            repo: "acme/web",
            branch: "polaris/fix",
            state: "idle",
            stateLabel: "Idle",
            live: true,
            createdAt: "2026-01-01T00:00:00.000Z"
        };
        thread = {
            session: row,
            entries: [
                { at: "1", type: "message", role: "user", text: "Fix it", detail: "" },
                { at: "2", type: "event", role: "tool.start", text: "Tool", detail: "Edit" },
                { at: "3", type: "message", role: "agent", text: "**Done**", detail: "" }
            ],
            view: { id: row.id, repoFullName: row.repo, place: "local", state: "idle", cli: "claude" },
            error: null
        };
        vi.mocked(fetch).mockImplementation(async (url) => {
            if (String(url).startsWith("/api/polar/code/thread")) return answer(thread);
            if (String(url).startsWith("/api/polar/code/choices")) return answer(CHOICES);
            return answer({ access, sessions: [row], next: null });
        });
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        expect(await screen.findByText("Fix it")).toBeTruthy();
        // The agent's words are Markdown, as an answer in Chat is.
        expect((await screen.findByText("Done")).tagName).toBe("STRONG");
        // Its work sits between the messages as lines, the Claude Code way,
        // with no fold around the turn.
        expect(screen.getByText("Tool")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "1 step" })).toBeNull();
        expect(screen.getByRole("textbox", { name: "Reply to the agent" })).toBeTruthy();
    });
});

describe("how the agent asks before it acts", () => {
    const live = {
        id: "33333333-3333-4333-8333-333333333333",
        title: "Fix the login form",
        repo: "acme/web",
        branch: "",
        state: "running",
        stateLabel: "Running",
        live: true,
        createdAt: "2026-01-01T00:00:00.000Z"
    };

    it("starts Claude Code on the mode picked, and starts the next task on it too", async () => {
        access = "manage";
        render(<Harness />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(codeOption);
        const box = await screen.findByRole("textbox", { name: "Task for the agent" });
        await screen.findByRole("button", { name: /^Where the agent works: acme\/web/ });
        const mode = screen.getByRole("button", { name: /^Session options: Permissions: Full access/ });
        fireEvent.pointerDown(mode, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: /Ask first/ }));
        expect(screen.getByRole("button", { name: /^Session options: Permissions: Ask first/ })).toBeTruthy();
        fireEvent.change(box, { target: { value: "Fix the login form" } });
        const send = screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(started[0]).toMatchObject({
            pick: { source: accountSourceKey(PLAN) },
            permissionMode: "ask"
        });
        expect(started[0]).not.toHaveProperty("cli");
        expect(window.localStorage.getItem("polar.code.permissionMode")).toBe("ask");
    });

    it("puts a waiting question where the reply goes, and sends the answer", async () => {
        access = "manage";
        const answered: unknown[] = [];
        thread = {
            session: live,
            entries: [],
            error: null,
            canManage: false,
            permission: {
                id: "44444444-4444-4444-8444-444444444444",
                tool: "Bash",
                detail: "rm -rf build",
                at: "2026-01-01T00:00:01.000Z"
            }
        };
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            if (String(url).startsWith("/api/polar/code/thread")) return answer(thread);
            if (String(url).startsWith("/api/polar/code/choices")) return answer(CHOICES);
            if (String(url) === "/api/agents/sessions/permission") {
                answered.push(JSON.parse(String(init?.body)));
                thread = { ...(thread as object), permission: null };
                return answer({ status: "deny" });
            }
            return answer({ access, sessions: [live], next: null });
        });
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        expect(await screen.findByText("The agent wants to use Bash")).toBeTruthy();
        expect(screen.getByText("rm -rf build")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Deny" }));
        await waitFor(() =>
            expect(answered).toEqual([
                { requestId: "44444444-4444-4444-8444-444444444444", choice: "deny" }
            ])
        );
        await waitFor(() => expect(screen.queryByText("The agent wants to use Bash")).toBeNull());
    });
});

describe("starting from an issue or a skill", () => {
    it("starts from an issue with nothing typed, and names the skill picked", async () => {
        access = "manage";
        vi.mocked(fetch).mockImplementation(async (url, init) => {
            const address = String(url);
            if (address.startsWith("/api/polar/code/thread")) return answer(thread);
            if (address.startsWith("/api/polar/code/choices"))
                return answer({
                    ...CHOICES,
                    skills: [{ name: "tdd", description: "Tests first" }]
                });
            if (address.startsWith("/api/polar/code/issues"))
                return answer({
                    items: [{ number: 42, title: "Login fails on Safari", labels: ["bug"] }]
                });
            if (address.startsWith("/api/polar/code/branches"))
                return answer({ defaultBranch: "main", branches: ["main"] });
            if (address.startsWith("/api/polar/code/start")) {
                started.push(JSON.parse(String(init?.body)));
                return answer({ id: "33333333-3333-4333-8333-333333333333" });
            }
            return answer({ access, sessions: [], next: null });
        });
        render(<Harness />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(codeOption);
        await screen.findByRole("button", { name: /^Where the agent works: acme\/web/ });
        // Nothing typed and no issue: the button is the voice one, not a send.
        expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();

        fireEvent.pointerDown(screen.getByRole("button", { name: "From an issue: none" }), {
            button: 0,
            ctrlKey: false
        });
        fireEvent.click(await screen.findByRole("menuitem", { name: /Login fails on Safari/ }));
        expect(screen.getByRole("button", { name: "From an issue: #42 Login fails on Safari" })).toBeTruthy();

        // A skill has no chip: it is picked with "/" in the box.
        expect(screen.queryByRole("button", { name: /^Skill/ })).toBeNull();
        const box = screen.getByRole("textbox", { name: "Task for the agent" });
        fireEvent.change(box, { target: { value: "/tdd" } });
        await screen.findByRole("listbox", { name: "Commands" });
        fireEvent.keyDown(box, { key: "Enter" });
        await waitFor(() => expect(screen.getByLabelText("Skill: /tdd")).toBeTruthy());

        const send = screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(started[0]).toMatchObject({
            title: "#42 Login fails on Safari",
            prompt: "",
            issueNumber: 42,
            skill: "tdd"
        });
    });
});

describe("the voice call on a Code session", () => {
    const ROW = {
        id: "33333333-3333-4333-8333-333333333333",
        title: "Fix the login form",
        repo: "acme/web",
        branch: "",
        state: "idle",
        stateLabel: "Waiting for you",
        live: true,
        createdAt: "2026-01-01T00:00:00.000Z"
    };
    const VIEW = {
        id: ROW.id,
        cli: "claude",
        state: "idle",
        repoFullName: "acme/web",
        permissionMode: null,
        useMachineLogin: true,
        runnerId: null,
        hostId: null
    };

    function serve(session: typeof ROW, canManage: boolean) {
        thread = { session, entries: [], error: null, view: VIEW, canManage, permission: null };
        vi.mocked(fetch).mockImplementation(async (url) => {
            if (String(url).startsWith("/api/polar/code/thread")) return answer(thread);
            if (String(url).startsWith("/api/polar/code/choices")) return answer(CHOICES);
            if (String(url).startsWith("/api/polar/code?") || String(url) === "/api/polar/code")
                return answer({ access, sessions: [session], next: null });
            return answer({});
        });
    }

    async function openSession() {
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
    }

    it("opens the call on a live session the person may steer", async () => {
        access = "manage";
        serve(ROW, true);
        // A microphone still being asked for: the call stays on "listening".
        Object.defineProperty(navigator, "mediaDevices", {
            configurable: true,
            value: { getUserMedia: () => new Promise(() => undefined) }
        });
        await openSession();
        const voice = await screen.findByRole("button", { name: "Voice mode" });
        await waitFor(() => expect(voice.getAttribute("aria-disabled")).not.toBe("true"));
        fireEvent.click(voice);
        // The call's own controls, above the composer; the button is spent while it is open.
        expect(await screen.findByRole("button", { name: "End call" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "End call" }));
        await waitFor(() => expect(screen.queryByRole("button", { name: "End call" })).toBeNull());
    });

    it("refuses the call on a session that has stopped", async () => {
        access = "manage";
        serve({ ...ROW, state: "stopped", stateLabel: "Stopped", live: false }, true);
        await openSession();
        // A stopped session keeps its reply box: a typed message starts it
        // again. A call needs it up first, so the button refuses and says why.
        const voice = await screen.findByRole("button", { name: "Send a message to restart it, then talk to it" });
        expect(voice.getAttribute("aria-disabled")).toBe("true");
        expect(screen.queryByText(/This session has ended/)).toBeNull();
        fireEvent.click(voice);
        expect(screen.queryByRole("button", { name: "End call" })).toBeNull();
    });

    it("refuses the call to somebody who may only read the session", async () => {
        access = "read";
        serve(ROW, false);
        await openSession();
        await screen.findByRole("button", { name: "Session actions" });
        expect(screen.queryByRole("button", { name: "End call" })).toBeNull();
        // A reader has no composer, so nothing to call from.
        expect(screen.queryByRole("button", { name: "Voice mode" })).toBeNull();
    });
});

/**
 * BUG-0137: Escape and Stop on a Code session the agent is working in. Escape
 * stops the turn on one press, from the reply box or after a click in the
 * transcript, as Claude Code's "esc to interrupt" does; Stop leaves the
 * running state and the next message goes.
 */
describe("stopping a working Code session", () => {
    const WORKING = {
        id: "33333333-3333-4333-8333-333333333333",
        title: "Fix the login form",
        repo: "acme/web",
        branch: "",
        state: "working",
        stateLabel: "Working",
        live: true,
        createdAt: "2026-01-01T00:00:00.000Z"
    };
    const VIEW = {
        id: WORKING.id,
        cli: "claude",
        state: "working",
        repoFullName: "acme/web",
        permissionMode: null,
        useMachineLogin: true,
        runnerId: null,
        hostId: null
    };
    let state = "working";
    const posted: string[] = [];

    function serve() {
        posted.length = 0;
        vi.mocked(fetch).mockImplementation(async (url) => {
            const path = String(url);
            const session = { ...WORKING, state, stateLabel: state === "working" ? "Working" : "Waiting for you" };
            if (path.startsWith("/api/polar/code/thread"))
                return answer({
                    session,
                    entries: [{ at: "1", type: "message", role: "user", text: "Fix it", detail: "" }],
                    error: null,
                    view: { ...VIEW, state },
                    canManage: true,
                    permission: null
                });
            if (path.startsWith("/api/polar/code/choices")) return answer(CHOICES);
            if (path.startsWith("/api/polar/code?") || path === "/api/polar/code")
                return answer({ access, sessions: [session], next: null });
            if (path.startsWith("/api/polar/code/")) {
                posted.push(path);
                // The turn ends once it is stopped, as the runner reports it.
                if (path === "/api/polar/code/interrupt") state = "idle";
            }
            return answer({});
        });
    }

    async function openSession() {
        access = "manage";
        serve();
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        // Working: the composer's button is Stop.
        await screen.findByRole("button", { name: "Stop the agent" });
    }

    const interrupts = () => posted.filter((path) => path === "/api/polar/code/interrupt").length;

    beforeEach(() => {
        state = "working";
    });

    it("stops the turn on one Escape in the reply box", async () => {
        await openSession();
        const box = await screen.findByRole("textbox", { name: "Reply to the agent" });
        box.focus();
        fireEvent.keyDown(box, { key: "Escape", code: "Escape" });
        await waitFor(() => expect(interrupts()).toBe(1));
    });

    it("stops the turn on one Escape after a click in the transcript", async () => {
        await openSession();
        const said = await screen.findByText("Fix it");
        fireEvent.pointerDown(said);
        // A click on text focuses nothing: the press lands on the page itself.
        fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
        await waitFor(() => expect(interrupts()).toBe(1));
    });

    it("asks once when Escape is pressed again while the stop is on its way", async () => {
        await openSession();
        const box = await screen.findByRole("textbox", { name: "Reply to the agent" });
        box.focus();
        fireEvent.keyDown(box, { key: "Escape", code: "Escape" });
        fireEvent.keyDown(box, { key: "Escape", code: "Escape" });
        await waitFor(() => expect(interrupts()).toBe(1));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(interrupts()).toBe(1);
    });

    it("leaves Escape alone once the agent is waiting", async () => {
        state = "idle";
        access = "manage";
        serve();
        window.localStorage.setItem("polar.mode", "code");
        render(<Harness />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: /Fix the login form/ }));
        const box = await screen.findByRole("textbox", { name: "Reply to the agent" });
        fireEvent.keyDown(box, { key: "Escape", code: "Escape" });
        fireEvent.keyDown(box, { key: "Escape", code: "Escape" });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(interrupts()).toBe(0);
    });

    it("leaves the running state on Stop, and the next message goes", async () => {
        await openSession();
        fireEvent.click(screen.getByRole("button", { name: "Stop the agent" }));
        await waitFor(() => expect(interrupts()).toBe(1));
        // Not left on "Stopping..." or Stop: the composer sends again.
        await waitFor(() => expect(screen.queryByRole("button", { name: "Stop the agent" })).toBeNull());
        expect(screen.queryByRole("button", { name: "Stopping..." })).toBeNull();
        const box = screen.getByRole("textbox", { name: "Reply to the agent" });
        fireEvent.change(box, { target: { value: "Now add the tests" } });
        const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
        await waitFor(() => expect(send.disabled).toBe(false));
        fireEvent.click(send);
        await waitFor(() => expect(posted).toContain("/api/polar/code/prompt"));
    });
});
