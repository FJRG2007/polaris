// @vitest-environment jsdom

/**
 * The health notice and the security card as somebody uses them: a wrong webhook
 * address is put right with one button and the line goes away, a refusal says
 * why and keeps the line, and a cadence moves at once and goes back if refused.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ fix: vi.fn(), resume: vi.fn(), security: vi.fn() }));
vi.mock("next/navigation", () => ({
    usePathname: () => "/polar/settings/code-review",
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/app/(app)/polar/settings/code-review/health-actions", () => ({
    fixWebhookAddressAction: mocks.fix,
    resumeReviewRunsAction: mocks.resume,
    setSecurityAnalysisAction: mocks.security
}));

import { SecurityCard } from "@/app/(app)/polar/settings/code-review/security-card";
import { CodeReviewHealth } from "@/app/(app)/polar/settings/code-review/health-notice";

// What jsdom does not implement and the pickers call on the way open.
Object.assign(Element.prototype, {
    hasPointerCapture: () => false,
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    scrollIntoView: () => undefined
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

const wrongHook = [
    {
        kind: "webhook-url" as const,
        current: "https://old.example/hook",
        expected: "https://new.example/hook"
    }
];

describe("the code review health notice", () => {
    it("draws nothing when nothing is wrong", () => {
        const { container } = render(<CodeReviewHealth issues={[]} canManage isAdmin />, {
            wrapper: MessagesWrapper
        });
        expect(container.querySelector("[role=status]")).toBeNull();
    });

    it("puts the webhook address right and drops the line", async () => {
        mocks.fix.mockResolvedValue({});
        render(<CodeReviewHealth issues={wrongHook} canManage isAdmin />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByText(/https:\/\/old\.example\/hook/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Fix the address" }));
        await waitFor(() => expect(screen.queryByText(/old\.example/)).toBeNull());
        expect(mocks.fix).toHaveBeenCalledTimes(1);
    });

    it("keeps the line and says why when GitHub refuses, and offers no button to a non-administrator", async () => {
        mocks.fix.mockResolvedValue({ error: "GitHub did not accept the new address." });
        render(<CodeReviewHealth issues={wrongHook} canManage isAdmin />, {
            wrapper: MessagesWrapper
        });
        fireEvent.click(screen.getByRole("button", { name: "Fix the address" }));
        expect((await screen.findByRole("alert")).textContent).toContain("did not accept");
        expect(screen.getByText(/old\.example/)).toBeTruthy();
        cleanup();
        render(<CodeReviewHealth issues={wrongHook} canManage isAdmin={false} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.queryByRole("button", { name: "Fix the address" })).toBeNull();
    });

    it("gives the webhook advice to an administrator only", () => {
        const silent = [{ kind: "silent" as const, since: null }];
        render(<CodeReviewHealth issues={silent} canManage isAdmin />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByText(/webhook address and that it can reach/)).toBeTruthy();
        cleanup();
        render(<CodeReviewHealth issues={silent} canManage isAdmin={false} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.queryByText(/webhook address and that it can reach/)).toBeNull();
        expect(screen.getByText(/An administrator can check/)).toBeTruthy();
    });
});

const rows = [
    {
        id: "7b0c3b44-2a6f-4c6e-9b53-1f5ab0d6a001",
        name: "acme/app",
        choice: "off" as const,
        lastRunAt: null
    }
];

describe("the security analysis card", () => {
    it("explains an empty list", () => {
        render(<SecurityCard rows={[]} canManage />, { wrapper: MessagesWrapper });
        expect(
            screen.getByText("Turn on review for a repository to schedule its analysis.")
        ).toBeTruthy();
    });

    it("saves a cadence and goes back when the server refuses", async () => {
        mocks.security
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({ error: "Connect an AI provider first." });
        render(<SecurityCard rows={rows} canManage />, { wrapper: MessagesWrapper });
        const trigger = screen.getByRole("combobox", { name: "Security analysis for acme/app" });
        await userEvent.click(trigger);
        await userEvent.click(await screen.findByRole("option", { name: "Every week" }));
        await waitFor(() =>
            expect(mocks.security).toHaveBeenCalledWith({ repoId: rows[0].id, choice: "weekly" })
        );
        await userEvent.click(trigger);
        await userEvent.click(await screen.findByRole("option", { name: "Every day" }));
        expect((await screen.findByRole("alert")).textContent).toContain("AI provider");
        await waitFor(() => expect(trigger.textContent).toContain("Every week"));
    });
});
