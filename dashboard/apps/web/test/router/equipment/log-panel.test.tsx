// @vitest-environment jsdom
/**
 * A router's log screen: the newest lines with their severity, an empty log, a
 * read that failed, and what Polaris changed with how it went.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const reads = vi.hoisted(() => ({
    readLogAction: vi.fn(),
    readRouterActionsAction: vi.fn()
}));
vi.mock("@/app/(app)/router/reads", () => reads);
vi.mock("@/components/display-format", () => ({
    useDisplayFormat: () => ({ dateTime: (value: string) => value })
}));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));

const { LogPanel } = await import("@/app/(app)/router/equipment/log-panel");

// jsdom lays nothing out: without a size the virtualized list draws no line.
vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 480)
);

afterEach(cleanup);

const page = (entries: unknown[]) => ({ page: { entries, topics: [], more: false } });

describe("LogPanel", () => {
    it("shows the lines, then what Polaris changed and how it went", async () => {
        reads.readLogAction.mockResolvedValue(
            page([
                {
                    id: "*1",
                    time: "10:00:00",
                    topics: ["system", "error"],
                    message: "link down",
                    severity: "error"
                }
            ])
        );
        reads.readRouterActionsAction.mockResolvedValue({
            actions: [
                { id: "a", at: "now", summary: "Tried the lines", failure: "unconfirmed" }
            ]
        });
        render(<LogPanel routerId="one" />);
        expect(await screen.findByText("link down")).toBeTruthy();
        expect(screen.getByText("equipment.log.severity.error")).toBeTruthy();
        fireEvent.click(screen.getByText("equipment.log.polaris"));
        expect(await screen.findByText("Tried the lines")).toBeTruthy();
        expect(screen.getByText("equipment.log.failures.unconfirmed")).toBeTruthy();
    });

    it("says an empty log is empty", async () => {
        reads.readLogAction.mockResolvedValue(page([]));
        render(<LogPanel routerId="two" />);
        expect(await screen.findByText("equipment.log.empty")).toBeTruthy();
    });

    it("says why the log could not be read", async () => {
        reads.readLogAction.mockResolvedValue({ error: "unreachable" });
        render(<LogPanel routerId="three" />);
        expect(await screen.findByText("unreachable")).toBeTruthy();
    });
});
