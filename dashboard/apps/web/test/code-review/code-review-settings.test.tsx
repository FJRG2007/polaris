// @vitest-environment jsdom

/**
 * The Code review page as somebody uses it: the host switch and the search ask
 * the server for one page at a time, an unconnected host offers the button that
 * connects one, a repository's switch moves at once and goes back if the server
 * refuses, and a preference that changes nothing is never sent.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
    repos: vi.fn(),
    toggle: vi.fn(),
    save: vi.fn(),
    detail: vi.fn()
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/polar/settings/code-review",
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/components/polar/polar-state", () => ({ usePolarAllowed: () => true }));
vi.mock("@/app/(app)/polar/settings/code-review/repos-poll", () => ({
    codeReviewRepos: mocks.repos
}));
vi.mock("@/app/(app)/polar/settings/code-review/actions", () => ({
    setCodeReviewRepoAction: mocks.toggle,
    saveCodeReviewPreferencesAction: mocks.save,
    codeReviewRepoDetailAction: mocks.detail
}));
vi.mock("@/app/(app)/polar/settings/code-review/health-actions", () => ({
    setSecurityAnalysisAction: vi.fn(),
    fixWebhookAddressAction: vi.fn(),
    resumeReviewRunsAction: vi.fn()
}));
vi.mock("@/app/(app)/automations/code-review/repo-dialog", () => ({ RepoDialog: () => null }));
vi.mock("@/app/(app)/automations/code-review/actions", () => ({ removeRepoAction: vi.fn() }));

import { CodeReviewSettings } from "@/app/(app)/polar/settings/code-review/code-review-settings";

const row = (fullName: string, over: Record<string, unknown> = {}) => ({
    provider: "github",
    fullName,
    projectId: null,
    private: false,
    on: false,
    own: null,
    repoId: null,
    error: null,
    ...over
});

function draw(canManage = true) {
    return render(
        <CodeReviewSettings
            initialPreferences={{ autoReview: true, trigger: "open", exhaustive: false }}
            canManage={canManage}
            hasModel
        />,
        { wrapper: MessagesWrapper }
    );
}

beforeEach(() => {
    window.sessionStorage.clear();
    mocks.repos.mockImplementation(async (input: { provider: string }) =>
        input.provider === "gitlab"
            ? { connected: false, repos: [], next: null }
            : {
                  connected: true,
                  repos: [row("acme/app"), row("acme/api", { on: true })],
                  next: "20"
              }
    );
    mocks.toggle.mockResolvedValue({ on: true });
    mocks.save.mockImplementation(async (value: unknown) => ({ saved: value }));
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("the Code review page", () => {
    it("lists the first page of GitHub repositories and offers the next", async () => {
        draw();
        expect(await screen.findByText("acme/app")).toBeTruthy();
        expect(mocks.repos).toHaveBeenCalledWith(
            { provider: "github", search: "", cursor: null },
            expect.any(AbortSignal)
        );
        fireEvent.click(screen.getByRole("button", { name: "Load more" }));
        await waitFor(() =>
            expect(mocks.repos).toHaveBeenLastCalledWith(
                { provider: "github", search: "", cursor: "20" },
                expect.any(AbortSignal)
            )
        );
    });

    it("searches on the server once typing rests", async () => {
        draw();
        await screen.findByText("acme/app");
        fireEvent.change(screen.getByRole("searchbox", { name: "Search repositories" }), {
            target: { value: " api " }
        });
        await waitFor(() =>
            expect(mocks.repos).toHaveBeenLastCalledWith(
                { provider: "github", search: "api", cursor: null },
                expect.any(AbortSignal)
            )
        );
    });

    it("offers to connect a host with no account", async () => {
        draw();
        await screen.findByText("acme/app");
        fireEvent.click(screen.getByRole("radio", { name: "GitLab" }));
        expect(await screen.findByText("No GitLab account connected")).toBeTruthy();
        const connect = screen.getByRole("link", { name: "Connect GitLab" });
        expect(connect.getAttribute("href")).toContain("/account/connections?provider=gitlab");
        expect(connect.getAttribute("href")).toContain("return=%2Fpolar%2Fsettings%2Fcode-review");
    });

    it("turns a repository on at once and back off when the server refuses", async () => {
        let refuse: (value: { error: string }) => void = () => undefined;
        mocks.toggle.mockReturnValue(new Promise((resolve) => (refuse = resolve)));
        draw();
        const toggle = await screen.findByRole("switch", { name: "Review acme/app" });
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("true");
        expect(mocks.toggle).toHaveBeenCalledWith({
            provider: "github",
            fullName: "acme/app",
            projectId: null,
            isPrivate: false,
            enabled: true
        });
        await act(async () => refuse({ error: "The GitHub App is not installed on acme." }));
        expect(
            screen.getByRole("switch", { name: "Review acme/app" }).getAttribute("aria-checked")
        ).toBe("false");
        expect(screen.getByText("The GitHub App is not installed on acme.")).toBeTruthy();
    });

    it("says when a repository follows the default", async () => {
        draw();
        expect(await screen.findByText("Follows your Automatic review default")).toBeTruthy();
    });

    it("saves a changed preference and keeps a refused one off the screen", async () => {
        draw();
        fireEvent.click(screen.getByRole("switch", { name: "Exhaustive review" }));
        await waitFor(() =>
            expect(mocks.save).toHaveBeenCalledWith({
                autoReview: true,
                trigger: "open",
                exhaustive: true
            })
        );
        mocks.save.mockResolvedValueOnce({ error: "That change could not be saved. Try again." });
        fireEvent.click(screen.getByRole("switch", { name: "Automatic review" }));
        expect(await screen.findByText("That change could not be saved. Try again.")).toBeTruthy();
        expect(
            screen.getByRole("switch", { name: "Automatic review" }).getAttribute("aria-checked")
        ).toBe("true");
        expect(
            screen.getByText(/A repository's own switch above wins over this default/)
        ).toBeTruthy();
    });

    it("shows the settings but does not let them change without permission", async () => {
        draw(false);
        expect(
            (screen.getByRole("switch", { name: "Automatic review" }) as HTMLButtonElement).disabled
        ).toBe(true);
        const toggle = await screen.findByRole("switch", { name: "Review acme/app" });
        expect((toggle as HTMLButtonElement).disabled).toBe(true);
    });
});
