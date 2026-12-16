// @vitest-environment jsdom

/**
 * The internet lines are one section: a line the router already has but Polaris
 * does not manage is offered right there, and managing it opens the line form
 * filled in from what the router reported.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/router/equipment/actions", () => ({
    readWanPlanAction: vi.fn(async () => ({ wan: { mode: "failover", lines: [] } })),
    applyWanPlanAction: vi.fn()
}));

const { WanPanel } = await import("@/app/(app)/router/equipment/wan-panel");

afterEach(() => cleanup());

const STATUS = {
    board: "Test Router",
    version: "7.16",
    uptime: "1d",
    cpuLoad: 3,
    memoryUsed: 1,
    memoryTotal: 4,
    ports: [],
    wans: [
        {
            interface: "ether2",
            status: "bound",
            address: "192.0.2.10/24",
            gateway: "192.0.2.1",
            active: true
        },
        { interface: "ether1", status: "stopped", address: null, gateway: null, active: false }
    ]
} as never;

describe("WanPanel", () => {
    it("lists detected lines with their state instead of an empty state", async () => {
        render(<WanPanel routerId="r1" status={STATUS} />, { wrapper: MessagesWrapper });
        expect(await screen.findByText("ether2")).toBeTruthy();
        expect(screen.getByText("In use")).toBeTruthy();
        expect(screen.getByText("Stopped")).toBeTruthy();
        expect(screen.queryByText(/No line managed yet/)).toBeNull();
        expect(screen.getAllByRole("button", { name: "Manage this line" })).toHaveLength(2);
    });

    it("manages a detected line on its own port", async () => {
        render(<WanPanel routerId="r1" status={STATUS} />, { wrapper: MessagesWrapper });
        const buttons = await screen.findAllByRole("button", { name: "Manage this line" });
        fireEvent.click(buttons[0]!);
        await waitFor(() => expect(screen.getByText("Apply")).toBeTruthy());
        expect(screen.getAllByRole("button", { name: "Manage this line" })).toHaveLength(1);
        expect(screen.getByDisplayValue("Line 1")).toBeTruthy();
    });
});
