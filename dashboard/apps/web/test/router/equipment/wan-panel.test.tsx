// @vitest-environment jsdom

/**
 * The internet lines are one section: a line the router already has but Polaris
 * does not manage is offered right there, and managing it opens the line form
 * filled in from what the router reported.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    readWanPlanAction: vi.fn(async () => ({ wan: { mode: "failover", lines: [] } })),
    applyWanPlanAction: vi.fn()
}));

const { portRoles } = await import("@/lib/router/equipment/port-roles");
const { WanPanel } = await import("@/app/(app)/router/equipment/wan-panel");
const actions = await import("@/app/(app)/router/equipment/actions");

afterEach(() => {
    cleanup();
    // A line left unapplied by one test is offered back to the next.
    globalThis.localStorage?.clear();
});

const STATUS = {
    board: "Test Router",
    version: "7.16",
    uptime: "1d",
    cpuLoad: 3,
    memoryUsed: 1,
    memoryTotal: 4,
    ports: [],
    wanPorts: [],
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
        render(<WanPanel routerId="r1" status={STATUS} uses={portRoles(null, [])} />, {
            wrapper: MessagesWrapper
        });
        expect(await screen.findByText("ether2")).toBeTruthy();
        expect(screen.getByText("In use")).toBeTruthy();
        expect(screen.getByText("Stopped")).toBeTruthy();
        expect(screen.queryByText(/No line managed yet/)).toBeNull();
        expect(screen.getAllByRole("button", { name: "Manage this line" })).toHaveLength(2);
    });

    it("manages a detected line on its own port", async () => {
        render(<WanPanel routerId="r1" status={STATUS} uses={portRoles(null, [])} />, {
            wrapper: MessagesWrapper
        });
        const buttons = await screen.findAllByRole("button", { name: "Manage this line" });
        fireEvent.click(buttons[0]!);
        await waitFor(() => expect(screen.getByText("Apply")).toBeTruthy());
        expect(screen.getAllByRole("button", { name: "Manage this line" })).toHaveLength(1);
        expect(screen.getByDisplayValue("Line 1")).toBeTruthy();
    });

    it("warns before applying only when a line's DHCP client changes", async () => {
        render(<WanPanel routerId="r2" status={STATUS} uses={portRoles(null, [])} />, {
            wrapper: MessagesWrapper
        });
        const buttons = await screen.findAllByRole("button", { name: "Manage this line" });
        fireEvent.click(buttons[0]!);
        fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
        expect(await screen.findByText(/undoes the change by itself/)).toBeTruthy();
        expect(screen.queryByText(/can interrupt that line/)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        fireEvent.click(await screen.findByRole("button", { name: "Manage this line" }));
        fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
        expect(await screen.findByText(/can interrupt that line/)).toBeTruthy();
    });

    it("starts a new line on a free port, never on a trunk or a network's port", async () => {
        const ports = ["ether3", "ether4", "ether5"].map((name) => ({
            name,
            running: true,
            disabled: false,
            comment: "",
            cage: null
        }));
        const uses = portRoles(
            {
                trunkPorts: ["ether3"],
                serverPort: null,
                networks: [{ vlan: 10, accessPorts: ["ether4"], polarisReach: false }]
            },
            []
        );
        const status = { ...(STATUS as object), wans: [], ports } as never;
        render(<WanPanel routerId="r1" status={status} uses={uses} />, {
            wrapper: MessagesWrapper
        });
        await screen.findByText(/No line managed yet/);
        fireEvent.click(screen.getByRole("button", { name: "Add line" }));
        expect(screen.getByRole("combobox", { name: "Port" }).textContent).toContain("ether5");
    });

    it("starts a new line on a port kept for providers, and marks only what is not applied", async () => {
        const ports = ["ether1", "ether2", "ether3", "ether9"].map((name) => ({
            name,
            running: true,
            disabled: false,
            comment: "",
            cage: null
        }));
        const wanPorts = ["ether1", "ether2", "ether3"];
        const applied = (number: number) => ({
            id: `l${number}`,
            name: `Fiber ${number}`,
            interface: `ether${number}`,
            addressing: "dhcp" as const,
            gateway: null,
            probe: number === 1 ? "1.0.0.1" : "9.9.9.9",
            weight: 1,
            distance: null,
            clampMss: false,
            peerDns: null
        });
        vi.mocked(actions.readWanPlanAction).mockResolvedValue({
            wan: { mode: "failover", lines: [applied(1), applied(2)] }
        });
        const status = { ...(STATUS as object), ports, wanPorts } as never;
        render(<WanPanel routerId="r9" status={status} uses={portRoles(null, wanPorts)} />, {
            wrapper: MessagesWrapper
        });
        await screen.findByDisplayValue("Fiber 1");
        expect(screen.queryByText("Not applied yet")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Add line" }));
        const pickers = screen.getAllByRole("combobox", { name: "Port" });
        expect(pickers).toHaveLength(3);
        expect(pickers[2]!.textContent).toContain("ether3");
        expect(screen.getAllByText("Not applied yet")).toHaveLength(1);
    });

    it("says a PPPoE password is stored instead of asking for it again", async () => {
        const line = {
            id: "office",
            name: "Office",
            interface: "ether1",
            addressing: "pppoe",
            gateway: null,
            probe: "1.0.0.1",
            weight: 1,
            distance: null,
            clampMss: false,
            peerDns: null,
            pppoe: { username: "line-user", service: null, mtu: null, mru: null },
            ipv6: false
        };
        vi.mocked(actions.readWanPlanAction).mockResolvedValue({
            wan: { mode: "failover", lines: [line], forwards: [], hairpin: false },
            pppoeKept: ["office"]
        } as never);
        render(<WanPanel routerId="r8" status={STATUS} uses={portRoles(null, [])} />, {
            wrapper: MessagesWrapper
        });
        await screen.findByDisplayValue("line-user");
        const box = screen.getByLabelText("Password") as HTMLInputElement;
        expect(box.type).toBe("password");
        expect(box.placeholder).toBe("Stored. Type to replace it.");
        expect(box.value).toBe("");
    });
});
