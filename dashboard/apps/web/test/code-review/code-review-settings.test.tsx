// @vitest-environment jsdom

/**
 * The Code review page as somebody uses it the first time: an empty list says
 * one line and offers one button; Add repository opens the picker Deploy uses,
 * and a pick connects the repository on the defaults without asking anything
 * about models or options; the connected repositories are a table whose switch
 * moves at once and goes back if the server refuses, and whose model is a
 * human name.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
    list: vi.fn(),
    toggle: vi.fn(),
    save: vi.fn(),
    choices: vi.fn(),
    search: vi.fn(),
    gitlab: vi.fn()
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/polar/code-review/repositories",
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/components/polar/polar-state", () => ({ usePolarAllowed: () => true }));
vi.mock("@/app/(app)/polar/code-review/repos-poll", () => ({
    codeReviewRepos: mocks.gitlab
}));
vi.mock("@/app/(app)/polar/code-review/review-memory-actions", () => ({
    readReviewMemoryAction: vi.fn(),
    changeReviewMemoryAction: vi.fn()
}));
vi.mock("@/app/(app)/polar/code-review/actions", () => ({
    setCodeReviewRepoAction: mocks.toggle,
    saveCodeReviewPreferencesAction: mocks.save,
    listConnectedReposAction: mocks.list
}));
vi.mock("@/app/(app)/polar/code-review/health-actions", () => ({
    setSecurityAnalysisAction: vi.fn(),
    fixWebhookAddressAction: vi.fn(),
    resumeReviewRunsAction: vi.fn()
}));
vi.mock("@/app/(app)/polar/code-review/agent-actions", () => ({
    listAgentRepoChoices: mocks.choices,
    searchAgentRepoChoices: mocks.search
}));

import { PreferencesCard } from "@/app/(app)/polar/code-review/preferences-card";
import { RepositoriesView } from "@/app/(app)/polar/code-review/repositories-view";

const row = (fullName: string, over: Record<string, unknown> = {}) => ({
    provider: "github",
    fullName,
    projectId: null,
    repoId: "0190c6a0-0000-7000-8000-000000000001",
    private: false,
    on: true,
    lastRunAt: null,
    execution: "server",
    model: { automatic: true, name: null },
    error: null,
    ...over
});

function draw(canManage = true) {
    return render(<RepositoriesView canManage={canManage} />, { wrapper: MessagesWrapper });
}

beforeEach(() => {
    window.sessionStorage.clear();
    mocks.list.mockResolvedValue({ items: [], next: null });
    mocks.toggle.mockResolvedValue({ on: true, repoId: "repo-9" });
    mocks.save.mockImplementation(async (value: unknown) => ({ saved: value }));
    mocks.choices.mockResolvedValue({
        connected: true,
        repos: [{ fullName: "acme/app", defaultBranch: "main", private: true }]
    });
    mocks.search.mockResolvedValue({ repos: [] });
    mocks.gitlab.mockResolvedValue({ connected: false, repos: [], next: null });
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("the Code review page, first visit", () => {
    it("says in one line that nothing is connected and offers Add repository", async () => {
        draw();
        expect(await screen.findByText("No repositories yet")).toBeTruthy();
        expect(
            screen.getByText("Add a repository and Polar reviews its pull requests.")
        ).toBeTruthy();
        // No model, option or settings field sits on the page itself.
        expect(screen.queryByRole("combobox", { name: /model/i })).toBeNull();
        expect(screen.getAllByRole("button", { name: "Add repository" }).length).toBeGreaterThan(0);
    });

    it("connects a picked repository with nothing asked about models or options", async () => {
        draw();
        await screen.findByText("No repositories yet");
        fireEvent.click(screen.getAllByRole("button", { name: "Add repository" })[0]!);
        const dialog = await screen.findByRole("dialog");
        expect(dialog.textContent).toContain("Pick one. It starts on your defaults");
        // Nothing but the host and the picker: no model, effort or switch to fill in.
        expect(dialog.querySelector("select, [role=switch]")).toBeNull();
        fireEvent.click(await screen.findByRole("button", { name: /acme\/app/ }));
        await waitFor(() =>
            expect(mocks.toggle).toHaveBeenCalledWith({
                provider: "github",
                fullName: "acme/app",
                projectId: null,
                isPrivate: true,
                enabled: true
            })
        );
        expect(await screen.findByText("acme/app added.")).toBeTruthy();
        // The way on: the pages of the repository that was just connected.
        const open = screen.getByRole("link", { name: "Open its settings" });
        expect(open.getAttribute("href")).toBe("/polar/code-review/repositories/repo-9");
        // The table is read again so the new row shows without a reload.
        await waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(1));
    });

    it("keeps the dialog open and says why when the server refuses the repository", async () => {
        mocks.toggle.mockResolvedValue({ error: "The GitHub App is not installed on acme." });
        draw();
        await screen.findByText("No repositories yet");
        fireEvent.click(screen.getAllByRole("button", { name: "Add repository" })[0]!);
        fireEvent.click(await screen.findByRole("button", { name: /acme\/app/ }));
        expect(await screen.findByText("The GitHub App is not installed on acme.")).toBeTruthy();
        expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("offers no Add button to somebody who may only read", async () => {
        draw(false);
        await screen.findByText("No repositories yet");
        expect(screen.queryByRole("button", { name: "Add repository" })).toBeNull();
    });
});

describe("the connected repositories", () => {
    beforeEach(() => {
        mocks.list.mockResolvedValue({
            items: [
                row("acme/app"),
                row("acme/api", {
                    repoId: "0190c6a0-0000-7000-8000-000000000002",
                    on: false,
                    model: { automatic: false, name: "Claude Opus 4.1" }
                })
            ],
            next: null
        });
    });

    it("shows each repository with its model as a name, and a link to its pages", async () => {
        draw();
        const app = await screen.findByRole("link", { name: "acme/app" });
        expect(app.getAttribute("href")).toBe(
            "/polar/code-review/repositories/0190c6a0-0000-7000-8000-000000000001"
        );
        expect(screen.getByText("Claude Opus 4.1")).toBeTruthy();
        expect(screen.getByText("Automatic")).toBeTruthy();
        expect(screen.getAllByText("Never").length).toBeGreaterThan(0);
    });

    it("searches on the server", async () => {
        draw();
        await screen.findByRole("link", { name: "acme/app" });
        fireEvent.change(screen.getByRole("searchbox", { name: "Search repositories" }), {
            target: { value: " api " }
        });
        await waitFor(() =>
            expect(mocks.list.mock.calls.some((call) => call[1]?.query === "api")).toBe(true)
        );
    });

    it("turns a repository on at once and back off when the server refuses", async () => {
        let refuse: (value: { error: string }) => void = () => undefined;
        mocks.toggle.mockReturnValue(new Promise((resolve) => (refuse = resolve)));
        draw();
        await screen.findByRole("link", { name: "acme/api" });
        const toggle = screen.getByRole("switch", { name: "Review acme/api" });
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("true");
        expect(mocks.toggle).toHaveBeenCalledWith({
            provider: "github",
            fullName: "acme/api",
            projectId: null,
            isPrivate: false,
            enabled: true
        });
        await act(async () => refuse({ error: "The GitHub App is not installed on acme." }));
        expect(
            screen.getByRole("switch", { name: "Review acme/api" }).getAttribute("aria-checked")
        ).toBe("false");
        expect(screen.getByText("The GitHub App is not installed on acme.")).toBeTruthy();
    });

    it("does not let the switch move without permission", async () => {
        draw(false);
        await screen.findByRole("link", { name: "acme/app" });
        const toggle = screen.getByRole("switch", { name: "Stop reviewing acme/app" });
        expect((toggle as HTMLButtonElement).disabled).toBe(true);
    });
});

describe("a person's review defaults", () => {
    it("saves only a changed preference", async () => {
        render(
            <PreferencesCard
                initial={{ autoReview: true, trigger: "open", exhaustive: false }}
                canManage
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("switch", { name: "Exhaustive review" }));
        await waitFor(() =>
            expect(mocks.save).toHaveBeenCalledWith({
                autoReview: true,
                trigger: "open",
                exhaustive: true
            })
        );
    });
});
