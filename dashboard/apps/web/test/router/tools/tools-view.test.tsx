// @vitest-environment jsdom

/**
 * The Tools screen, rendered: ping, traceroute, torch, traffic and Wake on LAN
 * each read and act through the server actions in `actions.ts`, which is the
 * only place the router is ever reached - mocked here, so the screen is what is
 * actually exercised.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ROUTER = {
    id: "0b6f1c0e-5a3d-4c1e-9d7a-000000000001",
    kind: "routeros",
    name: "Core router"
};

vi.mock("@/app/(app)/router/equipment/actions", () => ({
    listEquipmentAction: vi.fn(async () => ({ items: [ROUTER] }))
}));

const pingAction = vi.fn();
const tracerouteAction = vi.fn(async () => ({ hops: [] }));
const torchAction = vi.fn(async () => ({ rows: [] }));
const trafficAction = vi.fn(async () => ({ interfaces: [] }));
const graphingAction = vi.fn(async () => ({ enabled: false, interfaces: [] }));
const enableGraphingAction = vi.fn(async () => ({ enabled: true, interfaces: ["ether1"] }));
const wakeTargetsAction = vi.fn(async () => ({ items: [] }));
const wakeAction = vi.fn(async () => ({}));

vi.mock("@/app/(app)/router/tools/actions", () => ({
    readSourcesAction: vi.fn(async () => ({
        interfaces: [{ name: "ether1", type: "ether", running: true }],
        addresses: [{ address: "192.0.2.5", interface: "ether1" }]
    })),
    pingAction: (input: unknown) => pingAction(input),
    tracerouteAction: (input: unknown) => tracerouteAction(input),
    torchAction: (input: unknown) => torchAction(input),
    trafficAction: (input: unknown) => trafficAction(input),
    graphingAction: (routerId: string) => graphingAction(routerId),
    enableGraphingAction: (routerId: string) => enableGraphingAction(routerId),
    wakeTargetsAction: (routerId: string, query: string) => wakeTargetsAction(routerId, query),
    wakeAction: (input: unknown) => wakeAction(input)
}));

const { ToolsSection } = await import("@/app/(app)/router/tools/tools-view");

afterEach(() => {
    cleanup();
    pingAction.mockReset();
    tracerouteAction.mockClear();
    torchAction.mockClear();
    trafficAction.mockClear();
    graphingAction.mockClear();
    enableGraphingAction.mockClear();
    wakeTargetsAction.mockClear();
    wakeAction.mockClear();
    window.localStorage?.clear();
});

const open = () => render(<ToolsSection />, { wrapper: MessagesWrapper });

describe("Ping", () => {
    it("runs one probe at a time against the router and lists each reply", async () => {
        pingAction.mockResolvedValue({
            result: { replies: [{ host: "10.0.0.1", ttl: 64, size: 56, timeMs: 1.2, status: "" }] }
        });
        open();
        const target = await screen.findByLabelText("Host or address");
        fireEvent.change(target, { target: { value: "10.0.0.1" } });
        fireEvent.click(screen.getByRole("button", { name: "Run" }));
        await waitFor(() => expect(screen.getAllByText("10.0.0.1").length).toBe(4));
        expect(screen.getByText(/4 of 4 answered, 0% lost\./)).toBeTruthy();
        expect(pingAction).toHaveBeenCalledWith(
            expect.objectContaining({ routerId: ROUTER.id, target: "10.0.0.1", count: 1 })
        );
    });

    it("keeps Run disabled for a target that cannot be a host or address", async () => {
        open();
        const target = await screen.findByLabelText("Host or address");
        fireEvent.change(target, { target: { value: "not a host!!" } });
        expect(screen.getByRole("button", { name: "Run" }).hasAttribute("disabled")).toBe(true);
        expect(screen.getByText("Type a host name or an IP address.")).toBeTruthy();
    });
});

describe("Traceroute", () => {
    it("shows the router's hops once the run finishes", async () => {
        tracerouteAction.mockResolvedValueOnce({
            hops: [
                {
                    hop: 1,
                    address: "10.0.0.1",
                    lossPercent: 0,
                    sent: 1,
                    lastMs: 2,
                    avgMs: 2,
                    bestMs: 2,
                    worstMs: 2
                }
            ]
        });
        open();
        fireEvent.click(await screen.findByRole("radio", { name: "Traceroute" }));
        fireEvent.change(await screen.findByLabelText("Host or address"), {
            target: { value: "10.0.0.1" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Run" }));
        expect(await screen.findByText("10.0.0.1")).toBeTruthy();
        expect(tracerouteAction).toHaveBeenCalledWith(
            expect.objectContaining({ routerId: ROUTER.id, target: "10.0.0.1" })
        );
    });
});

describe("Traffic and graphing", () => {
    it("turns on graphing after confirming, for the whole router", async () => {
        open();
        fireEvent.click(await screen.findByRole("radio", { name: "Traffic" }));
        expect(await screen.findByText("Graphing is not enabled on the router")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Turn on graphing" }));
        expect(await screen.findByText(/private networks, such as your LAN or VPN/)).toBeTruthy();
        await act(async () =>
            fireEvent.click(screen.getAllByRole("button", { name: "Turn on graphing" }).at(-1)!)
        );
        await waitFor(() => expect(enableGraphingAction).toHaveBeenCalledWith(ROUTER.id));
        expect(await screen.findByText("The router is graphing its interfaces")).toBeTruthy();
    });
});

describe("Torch", () => {
    it("lists the biggest flows once the run finishes", async () => {
        torchAction.mockResolvedValueOnce({
            rows: [
                {
                    src: "10.0.0.5",
                    dst: "93.184.216.34",
                    protocol: "tcp",
                    srcPort: 51000,
                    dstPort: 443,
                    txBps: 125000,
                    rxBps: 980000,
                    srcName: "Laptop",
                    dstName: null
                }
            ]
        });
        open();
        fireEvent.click(await screen.findByRole("radio", { name: "Top talkers" }));
        fireEvent.click(await screen.findByRole("button", { name: "Run" }));
        expect(await screen.findByText("Laptop")).toBeTruthy();
        expect(screen.getByText("93.184.216.34:443")).toBeTruthy();
        expect(torchAction).toHaveBeenCalledWith(
            expect.objectContaining({ routerId: ROUTER.id, interface: "ether1" })
        );
    });
});

describe("Wake on LAN", () => {
    it("searches the router's clients and wakes the one picked", async () => {
        wakeTargetsAction.mockResolvedValue({
            items: [
                {
                    mac: "AA:BB:CC:00:11:22",
                    name: "Office PC",
                    ip: "10.0.0.20",
                    interface: "ether1",
                    online: false
                }
            ]
        });
        open();
        fireEvent.click(await screen.findByRole("radio", { name: "Wake on LAN" }));
        expect(await screen.findByText("Office PC")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Wake up" }));
        await waitFor(() =>
            expect(wakeAction).toHaveBeenCalledWith({
                routerId: ROUTER.id,
                mac: "AA:BB:CC:00:11:22",
                interface: "ether1"
            })
        );
    });
});
