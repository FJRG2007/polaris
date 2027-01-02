// @vitest-environment jsdom
/** A job's log: what the runner wrote while it runs, then GitHub's whole one. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const at = "2026-01-01T10:00:00.0000000Z";
let finalReady = false;
vi.mock("@/lib/poll-fetch", () => ({
    readPoll: async (path: string) => {
        if (path.endsWith("/live")) {
            const text = `${at} ##[group]Run tests\n${at} inside the group\n${at} ##[endgroup]\n${at} ##[error]it broke\n`;
            return { data: { state: "live", text, next: { file: 0, offset: 1 }, more: false, skipped: false } };
        }
        return finalReady ? { data: { text: `${at} the whole log\n`, truncated: false } } : { problem: "missing" };
    }
}));

const { JobLog } = await import("@/app/(app)/apps/runners/repos/[owner]/[repo]/runs/[runId]/job-log");

// jsdom lays nothing out, and rows are drawn only for a region with a size.
beforeAll(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 500));
});
afterEach(cleanup);

describe("a job's log", () => {
    it("shows live rows, folds a group and marks an error in words", async () => {
        render(<JobLog repo="acme/site" jobId={1} running />, { wrapper: MessagesWrapper });
        expect(await screen.findByText("inside the group")).toBeTruthy();
        expect(screen.getByText("Error")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Run tests" }));
        expect(screen.queryByText("inside the group")).toBeNull();
        expect(screen.queryByText("10:00:00.000")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Timestamps" }));
        expect(screen.getAllByText("10:00:00.000").length).toBeGreaterThan(0);
    });

    it("keeps the text on screen until GitHub's log replaces it", async () => {
        finalReady = false;
        const view = render(<JobLog repo="acme/site" jobId={2} running />, { wrapper: MessagesWrapper });
        await screen.findByText("it broke");
        view.rerender(<JobLog repo="acme/site" jobId={2} running={false} />);
        expect(screen.getByText("it broke")).toBeTruthy();
        expect(screen.getByText(/Fetching the whole log/)).toBeTruthy();
        cleanup();

        finalReady = true;
        const again = render(<JobLog repo="acme/site" jobId={3} running />, { wrapper: MessagesWrapper });
        await screen.findByText("it broke");
        again.rerender(<JobLog repo="acme/site" jobId={3} running={false} />);
        expect(await screen.findByText("the whole log")).toBeTruthy();
        expect(screen.queryByText("it broke")).toBeNull();
    });
});
