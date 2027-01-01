// @vitest-environment jsdom
/** The review panel of a session's pull request, as it is looked at. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const sent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/poll-fetch", () => ({ sendAction: sent }));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));

import { PullReviewPanel } from "@/components/agents/sessions/pull-review-panel";

const panel = () => render(<PullReviewPanel sessionId="s-1" onReviewed={() => undefined} />);
const openFiles = () => fireEvent.click(screen.getByText("session.pr.handReview.files"));

afterEach(() => {
    cleanup();
    sent.mockReset();
});

describe("the pull request review panel", () => {
    it("takes the skeleton away when the files cannot be read", async () => {
        sent.mockResolvedValue({ ok: false, problem: "failed" });
        const { container } = panel();
        openFiles();
        await screen.findByRole("alert");
        expect(container.querySelector(".animate-pulse")).toBeNull();
    });
});
