// @vitest-environment jsdom
/**
 * Code types into Chat's own composer: the same attach, microphone, picker and
 * voice buttons in the same places, with what an agent session cannot take
 * switched off and the reason on the button. The repository sits in a bar
 * above the task, whose menu offers GitHub's page for granting more
 * repositories; the branch is a chip under the composer. Nothing on either picker is written twice.
 *
 * `useChat` is replaced by a still store; everything else is real.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { codeSourcesFor } from "@/lib/polar/agents/code-sources";

const INSTALL = "https://github.com/apps/polaris-test/installations/new";

/** Claude Code signed in on the machine itself: the machine's sign-in source. */
const AGENTS = [
    {
        key: "claude",
        cli: "claude",
        label: "Claude Code",
        vendor: "Anthropic",
        docs: "",
        readiness: "ready" as const,
        accountId: null,
        account: "This machine's own login",
        mine: null,
        machine: true,
        apiKey: false,
        missing: []
    }
];

const CHOICES = {
    sharedWorkspace: false,
    installUrl: INSTALL as string | null,
    repos: [{ id: "22222222-2222-4222-8222-222222222222", name: "acme/web" }],
    hosts: [],
    agents: AGENTS,
    code: {
        sources: codeSourcesFor(AGENTS),
        personas: [],
        polarPolicy: { models: [], modelPolicy: "preferred" }
    }
};

/** The model picker on a Claude source, on its own default model. */
const PICKED = "Model: Default model - Claude subscription";

vi.mock("@ai-sdk/react", () => ({
    useChat: () => ({
        status: "ready",
        messages: [],
        error: undefined,
        sendMessage: async () => undefined,
        stop: async () => undefined,
        setMessages: () => undefined,
        regenerate: async () => undefined,
        addToolApprovalResponse: async () => undefined
    })
}));
vi.mock("@/components/agents/sessions/actions", () => ({
    sessionTurnsAction: async () => ({ ok: false, error: "invalid" }),
    stepSessionTurnAction: async () => ({ ok: false, error: "invalid" }),
    forkSessionAction: async () => ({ ok: false, error: "invalid" })
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/tasks",
    useRouter: () => ({ push: () => undefined })
}));
vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    )
}));

function answer(value: unknown): Response {
    return new Response(JSON.stringify({ value }), { status: 200 });
}

beforeEach(() => {
    CHOICES.installUrl = INSTALL;
    Element.prototype.scrollIntoView = () => undefined;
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
    // own. Kept as it was before Code was model-first: read as the machine's sign-in.
    window.localStorage.setItem("polar.code.agent", "tool:claude");
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
            if (url === "/api/polar/models")
                return Response.json({
                    providers: [
                        {
                            provider: "anthropic",
                            name: "Anthropic",
                            payers: ["own"],
                            models: [
                                {
                                    provider: "anthropic",
                                    model: "m-1",
                                    name: "Model One",
                                    reasoning: true
                                }
                            ]
                        }
                    ],
                    tools: {},
                    isAdmin: false,
                    voice: { dictation: true, speech: true, transcribers: [], transcriber: null }
                });
            if (url.startsWith("/api/polar/code/thread")) return answer(null);
            if (url.startsWith("/api/polar/code/choices")) return answer(CHOICES);
            if (url.startsWith("/api/polar/code/branches"))
                return answer({ defaultBranch: "main", branches: ["main", "dev", "release/2.0"] });
            if (url.startsWith("/api/polar/code"))
                return answer({ access: "manage", sessions: [], next: null });
            if (url === "/api/polar/threads") return Response.json({ threads: [] });
            return Response.json({});
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const { PolarChat } = await import("@/components/polar/polar-panel");

/** The labels of the composer's buttons, in the order they are drawn. */
function composerButtons(box: HTMLElement): string[] {
    const form = box.closest("form");
    if (!form) throw new Error("the box is not in a composer");
    return within(form)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.getAttribute("title") ?? "");
}

async function openCode() {
    const codeOption = await screen.findByRole("radio", { name: /code/i });
    await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(codeOption);
    const box = await screen.findByRole("textbox", { name: "Task for the agent" });
    await screen.findByRole("button", { name: PICKED });
    return box;
}

function press(trigger: HTMLElement) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
}

describe("Code's composer is Chat's", () => {
    it("draws the same controls, with what a session cannot take switched off and why", async () => {
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await screen.findAllByText("Automatic", { exact: false });
        const chatButtons = composerButtons(screen.getByLabelText("Message Polar"));
        expect(chatButtons).toEqual([
            "Add files, commands and more",
            "Dictate",
            "Microphone and model",
            "Write something to improve it",
            "Model, intelligence and key",
            "Voice mode"
        ]);

        const box = await openCode();
        const codeButtons = composerButtons(box);
        // The microphone and attach are the very same; a call needs a session, so
        // on a task not yet started it stays, refused.
        expect(codeButtons).toEqual([
            "Add files, commands and more",
            "Dictate",
            "Microphone and model",
            "Write something to improve it",
            PICKED,
            // One menu holds the permission mode, the end, the conversation, the engine
            // and where the session runs; the chip names the mode.
            "Session options: Permissions: Full access, When it's done: Wait for me, Conversation: Terminal, Engine: Your setting, Runs on: Polaris",
            "Start the task first, then talk to it"
        ]);
        const form = box.closest("form") as HTMLFormElement;
        const dictate = within(form).getByRole("button", { name: "Dictate" });
        expect((dictate as HTMLButtonElement).disabled).toBe(false);
        const attach = within(form).getByRole("button", { name: "Add files, commands and more" });
        expect(attach.getAttribute("aria-disabled")).not.toBe("true");
        const voice = within(form).getByRole("button", { name: /then talk to it/ });
        expect(voice.getAttribute("aria-disabled")).toBe("true");
        // The picker sits in the composer once, no tool is named, and the
        // repository is not in it.
        expect(within(form).getAllByText("Default model - Claude subscription")).toHaveLength(1);
        expect(within(form).queryByText(/Claude Code/)).toBeNull();
        expect(within(form).queryByText("acme/web")).toBeNull();
    });
});

describe("the repository and branch chip", () => {
    it("names the repository once and offers to add repositories on GitHub", async () => {
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        const bar = await screen.findByRole("button", {
            name: /^Where the agent works: acme\/web - main$/
        });
        expect(bar.getAttribute("title")).toBe("acme/web - main");
        expect(screen.getAllByText("acme/web")).toHaveLength(1);
        // One chip: no bar of its own above the task, no second chip for the branch.
        expect(screen.queryByRole("button", { name: /^Branch:/ })).toBeNull();

        press(bar);
        const add = await screen.findByRole("menuitem", { name: /Add repositories/ });
        expect(add.getAttribute("href")).toBe(INSTALL);
        expect(add.getAttribute("target")).toBe("_blank");
        expect(screen.getByRole("menuitem", { name: /No repository/ })).toBeTruthy();
        expect(screen.getByRole("menuitem", { name: "Refresh the list" })).toBeTruthy();
        expect(screen.getByRole("menuitem", { name: "Branch: main" })).toBeTruthy();
    });

    it("says why there is nothing to add where no GitHub App is set up", async () => {
        CHOICES.installUrl = null;
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        press(screen.getByRole("button", { name: /^Where the agent works/ }));
        const add = await screen.findByRole("menuitem", { name: /Add repositories/ });
        expect(add.getAttribute("aria-disabled")).toBe("true");
        expect(add.textContent).toContain("An administrator sets this up");
    });

    it("can still refresh after the first load of the list fails", async () => {
        const fetched = globalThis.fetch as ReturnType<typeof vi.fn>;
        const served = fetched.getMockImplementation() as (url: string) => Promise<Response>;
        let failed = false;
        fetched.mockImplementation(async (url: string) => {
            if (url.startsWith("/api/polar/code/choices") && !failed) {
                failed = true;
                return new Response("{}", { status: 500 });
            }
            return served(url);
        });
        render(<PolarChat />, { wrapper: MessagesWrapper });
        const codeOption = await screen.findByRole("radio", { name: /code/i });
        await waitFor(() => expect((codeOption as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(codeOption);
        const bar = await screen.findByRole("button", { name: /^Where the agent works/ });
        await waitFor(() => expect(failed).toBe(true));
        await waitFor(() => expect((bar as HTMLButtonElement).disabled).toBe(false));

        press(bar);
        fireEvent.click(await screen.findByRole("menuitem", { name: "Refresh the list" }));
        expect(await screen.findByRole("menuitem", { name: /acme\/web/ })).toBeTruthy();
    });
});

describe("the repository menu past its first page", () => {
    const LATER = { id: "33333333-3333-4333-8333-333333333333", name: "acme/zz" };

    it("reads the next page, and a pick from it survives a refresh", async () => {
        const fetched = globalThis.fetch as ReturnType<typeof vi.fn>;
        const served = fetched.getMockImplementation() as (url: string) => Promise<Response>;
        const asked: string[] = [];
        fetched.mockImplementation(async (url: string) => {
            if (url.startsWith("/api/polar/code/choices"))
                return answer({ ...CHOICES, reposNext: "after-web" });
            if (url.startsWith("/api/polar/code/repos")) {
                asked.push(url);
                return answer({ items: [LATER], next: null });
            }
            return served(url);
        });
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        press(await screen.findByRole("button", { name: /^Where the agent works: acme\/web/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Show more" }));
        fireEvent.click(await screen.findByRole("menuitem", { name: /acme\/zz/ }));
        expect(asked[0]).toContain("cursor=after-web");
        const bar = await screen.findByRole("button", {
            name: /^Where the agent works: acme\/zz/
        });

        // The first page no longer holds the pick: it is read back by id, not dropped.
        press(bar);
        fireEvent.click(await screen.findByRole("menuitem", { name: "Refresh the list" }));
        await waitFor(() => expect(asked.some((url) => url.includes(`id=${LATER.id}`))).toBe(true));
        expect(
            await screen.findByRole("button", {
                name: /^Where the agent works: acme\/zz/,
                // The menu is still open over it.
                hidden: true
            })
        ).toBeTruthy();
    });
});

describe("the branch, in the chip's submenu", () => {
    async function openBranches() {
        press(
            await screen.findByRole("button", { name: /^Where the agent works: acme\/web - main$/ })
        );
        fireEvent.click(await screen.findByRole("menuitem", { name: "Branch: main" }));
        return screen.findByPlaceholderText("Search branches");
    }

    it("names the default branch and lists the branches, the default one first", async () => {
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        const search = await openBranches();
        const menu = search.closest("[role=menu]") as HTMLElement;
        const items = within(menu)
            .getAllByRole("menuitem")
            .map((item) => item.textContent);
        expect(items).toEqual(["maindefault", "dev", "release/2.0"]);
        fireEvent.click(within(menu).getByRole("menuitem", { name: "release/2.0" }));
        expect(
            await screen.findByRole("button", {
                name: "Where the agent works: acme/web - release/2.0"
            })
        ).toBeTruthy();
    });

    it("searches the branches and takes one that is not listed", async () => {
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        const search = await openBranches();
        const menu = search.closest("[role=menu]") as HTMLElement;
        fireEvent.change(search, { target: { value: "rel" } });
        expect(
            within(menu)
                .getAllByRole("menuitem")
                .map((item) => item.textContent)
        ).toEqual(["release/2.0", 'Use "rel"']);
        fireEvent.change(search, { target: { value: "feat/new" } });
        fireEvent.click(within(menu).getByRole("menuitem", { name: 'Use "feat/new"' }));
        expect(
            await screen.findByRole("button", {
                name: "Where the agent works: acme/web - feat/new"
            })
        ).toBeTruthy();
    });

    it("is not offered without a repository", async () => {
        render(<PolarChat />, { wrapper: MessagesWrapper });
        await openCode();
        press(
            await screen.findByRole("button", { name: /^Where the agent works: acme\/web - main$/ })
        );
        fireEvent.click(await screen.findByRole("menuitem", { name: /No repository/ }));
        const chip = await screen.findByRole("button", {
            name: "Where the agent works: No repository"
        });
        press(chip);
        await screen.findByRole("menuitem", { name: "Refresh the list" });
        expect(screen.queryByRole("menuitem", { name: /^Branch:/ })).toBeNull();
    });
});
