// @vitest-environment jsdom

/**
 * A repository's own pages: the section list every route, link and tab agrees
 * on, the tabs that mark where you are, and the Model page - the repository's
 * model chosen in the shared picker (Automatic by default), saved only once it
 * differs, with a plan a repository run cannot use grayed instead of offered.
 */

import { MessagesWrapper } from "../setup/i18n";
import { repoSlugKey } from "@/lib/agents/repo-model";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeSourcesFor, polarSourcesFor } from "@/lib/polar/agents/code-sources";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen, within, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
    update: vi.fn(),
    models: vi.fn(),
    advice: vi.fn(),
    path: { current: "/polar/code-review/repositories/repo-1/model" },
    refresh: vi.fn()
}));

vi.mock("next/navigation", () => ({
    usePathname: () => mocks.path.current,
    useRouter: () => ({ push: () => undefined, refresh: mocks.refresh }),
    notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
    }
}));
vi.mock("@/app/(app)/polar/code-review/agent-actions", () => ({
    updateRepoConfigAction: mocks.update
}));
vi.mock("@/app/(app)/polar/code-review/agent-polls", () => ({
    repoModels: mocks.models,
    repoAdvice: mocks.advice
}));

import { CodeReviewNav } from "@/components/polar/code-review-nav";
import { ModelSection } from "@/app/(app)/polar/code-review/repositories/[repoId]/sections-run";
import {
    isRepoSection,
    REPO_SECTIONS,
    repoPath
} from "@/app/(app)/polar/code-review/repositories/[repoId]/sections";

const repo: AgentRepoView = {
    id: "repo-1",
    repoFullName: "acme/app",
    installationId: "1",
    isPrivate: true,
    execution: "server",
    poolId: null,
    poolName: null,
    model: "auto",
    effort: "medium",
    push: "restricted",
    shell: "restricted",
    enabled: true,
    pullRequests: null,
    issues: null,
    gate: null,
    review: {} as AgentRepoView["review"],
    learnings: "",
    setupScript: "",
    setupRequired: false,
    cues: "",
    previewCommand: "",
    roleAgents: {},
    workflowInstalledAt: null,
    error: null,
    automationCount: 0,
    lastRunAt: null
};

const sources = [
    ...codeSourcesFor(
        [
            {
                key: "codex:plan",
                cli: "codex",
                readiness: "ready",
                accountId: "plan-2",
                account: "team@example.test",
                mine: true,
                machine: false,
                apiKey: false,
                env: "CODEX_CHATGPT_AUTH"
            }
        ],
        [{ provider: "openai", model: "gpt-fixture-astra", name: "GPT Fixture Astra" }]
    ),
    ...polarSourcesFor(
        [
            {
                provider: "groq",
                name: "Groq",
                payers: ["own"],
                models: [{ provider: "groq", model: "fixture-small", name: "Fixture Small" }]
            }
        ],
        []
    )
];

const choices = {
    sources,
    problems: [],
    slugs: { [repoSlugKey("polar:groq", "fixture-small")]: "groq/fixture-small" },
    unavailable: { "account:plan-2": "plan" },
    viaInstance: [],
    publicAddress: true,
    prefixes: {},
    efforts: { "groq/fixture-small": ["low", "high"] },
    names: { "groq/fixture-small": "Fixture Small" }
};

beforeEach(() => {
    mocks.path.current = "/polar/code-review/repositories/repo-1/model";
    mocks.update.mockResolvedValue({ ok: true });
    mocks.models.mockResolvedValue(choices);
    mocks.advice.mockResolvedValue({ advice: null });
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
        clear: () => kept.clear()
    });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ order: [], recent: [] }), { status: 200 }))
    );
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("the routes of a repository", () => {
    it("names every section once, and rejects anything else", () => {
        expect(new Set(REPO_SECTIONS).size).toBe(REPO_SECTIONS.length);
        for (const section of REPO_SECTIONS) expect(isRepoSection(section)).toBe(true);
        for (const other of ["", "overview", "Model", "model/", "../x", "settings"])
            expect(isRepoSection(other)).toBe(false);
    });

    it("builds the overview as the bare address and a section under it", () => {
        expect(repoPath("repo-1")).toBe("/polar/code-review/repositories/repo-1");
        expect(repoPath("repo-1", "model")).toBe("/polar/code-review/repositories/repo-1/model");
    });
});

describe("the tabs", () => {
    it("link Overview and every section, and mark the page you are on", () => {
        render(<CodeReviewNav />, { wrapper: MessagesWrapper });
        const links = within(
            screen.getByRole("list", { name: "Repository pages" })
        ).getAllByRole("link");
        expect(links.map((link) => link.getAttribute("href"))).toEqual([
            repoPath("repo-1"),
            ...REPO_SECTIONS.map((section) => repoPath("repo-1", section))
        ]);
        const current = links.filter((link) => link.getAttribute("aria-current") === "page");
        expect(current.map((link) => link.textContent)).toEqual(["Model and agents"]);
    });
});

describe("the Model page", () => {
    it("starts on Automatic, offers no Save until something changes, and greys a plan", async () => {
        const user = userEvent.setup();
        render(<ModelSection repo={repo} canManage />, { wrapper: MessagesWrapper });
        // The repository's own model is the first picker; the roles below it have theirs.
        expect(screen.getAllByRole("button", { name: /Automatic/ })[0]).toBeTruthy();
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            true
        );
        expect(
            await screen.findByText(/Each run uses the first model your connected keys serve/)
        ).toBeTruthy();
        await user.click(screen.getAllByRole("button", { name: /Model/ })[0]!);
        const menu = await screen.findByRole("menu");
        await waitFor(() => expect(menu.textContent).toContain("team@example.test"));
        expect(menu.textContent).toMatch(
            /none of this plan's models can be called through polaris/i
        );
    });

    it("saves the picked model with the rest of the repository as it was", async () => {
        const user = userEvent.setup();
        render(<ModelSection repo={repo} canManage />, { wrapper: MessagesWrapper });
        await screen.findByText(/Each run uses the first model/);
        await user.click(screen.getAllByRole("button", { name: /Model/ })[0]!);
        // The sources arrive behind the page; the menu fills in when they do.
        await waitFor(() => expect(screen.getByRole("menu").textContent).toContain("Groq"));
        await user.click(await screen.findByRole("menuitem", { name: /Fixture Small/ }));
        await user.click(await screen.findByRole("button", { name: "Save" }));
        await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
        const sent = mocks.update.mock.calls[0]![0];
        expect(sent.repoId).toBe("repo-1");
        expect(sent.config).toMatchObject({
            model: "groq/fixture-small",
            execution: "server",
            push: "restricted",
            pullRequests: null,
            gate: null
        });
        // The page reads the repository again, which is what turns the bar to "Saved".
        await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    });

    it("is read-only without permission, and says so", () => {
        render(<ModelSection repo={repo} canManage={false} />, { wrapper: MessagesWrapper });
        expect(screen.getByText(/You can read these settings but not change them/)).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
});
