// @vitest-environment jsdom

/**
 * Adding a UniFi controller starts with a search of this server's network:
 * what answered is listed, picking a controller fills its address and port,
 * an access point nothing has adopted is said plainly with what Polaris can
 * do, and a router's form offers this server's gateway. The search itself is
 * a mocked action.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryResult } from "@/lib/router/discovery/service";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const discoverNetworkAction = vi.fn();
const hostGatewayAction = vi.fn();
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    probeEquipmentAction: vi.fn(),
    addEquipmentAction: vi.fn(),
    discoverNetworkAction,
    hostGatewayAction
}));

const { AddEquipmentDialog } = await import("@/app/(app)/router/equipment/add-equipment-dialog");

afterEach(() => {
    cleanup();
    discoverNetworkAction.mockReset();
    hostGatewayAction.mockReset();
});

const AP = {
    mac: "02:00:5e:10:20:30",
    address: "10.0.0.7",
    addresses: ["10.0.0.7"],
    model: "U6-Lite",
    platform: "U6L",
    hostname: null,
    firmware: null,
    uptimeSeconds: null,
    isController: false
};

function found(overrides: Partial<DiscoveryResult> = {}): DiscoveryResult {
    return {
        gateway: "10.0.0.1",
        gatewayMac: null,
        hostAddresses: ["10.0.0.5"],
        networks: ["10.0.0.5/24"],
        devices: [],
        controllers: [],
        limited: false,
        searched: 253,
        ...overrides
    };
}

function open(props: Partial<Parameters<typeof AddEquipmentDialog>[0]> = {}) {
    hostGatewayAction.mockResolvedValue({ gateway: "10.0.0.1" });
    render(<AddEquipmentDialog existing={[]} onClose={() => {}} onAdded={() => {}} {...props} />, {
        wrapper: MessagesWrapper
    });
    return screen.getByRole("dialog");
}

describe("AddEquipmentDialog discovery", () => {
    it("lists the controllers and devices found, and a pick fills address and port", async () => {
        discoverNetworkAction.mockResolvedValue({
            result: found({
                devices: [{ ...AP, factoryDefault: false }],
                controllers: [
                    {
                        address: "10.0.0.20",
                        port: 8443,
                        kind: "application",
                        name: null,
                        version: "8.0.24",
                        network: true
                    }
                ]
            })
        });
        const dialog = open();
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        const panel = await within(dialog).findByRole("region", { name: "Found on this network" });
        const controllers = await within(panel).findByRole("list", { name: "Controllers" });
        expect(controllers.textContent).toContain("UniFi Network application");
        expect(controllers.textContent).toContain("10.0.0.20:8443");
        const devices = within(panel).getByRole("list", { name: "UniFi devices" });
        expect(devices.textContent).toContain("U6-Lite");
        expect(devices.textContent).toContain("02:00:5e:10:20:30");
        expect(devices.textContent).toContain("Adopted");
        expect(panel.textContent).toContain("10.0.0.1");

        fireEvent.click(within(panel).getByRole("button", { name: "Use 10.0.0.20:8443" }));
        expect((within(dialog).getByLabelText("Address *") as HTMLInputElement).value).toBe(
            "10.0.0.20"
        );
        expect((within(dialog).getByLabelText("Port") as HTMLInputElement).value).toBe("8443");
        expect(discoverNetworkAction).toHaveBeenCalledWith({ fresh: false });
    });

    it("says plainly when an access point is adopted by nothing, and offers what Polaris can do", async () => {
        discoverNetworkAction.mockResolvedValue({
            result: found({ devices: [{ ...AP, factoryDefault: true }] })
        });
        const onManageNatively = vi.fn();
        const onRunController = vi.fn();
        const dialog = open({ onManageNatively, onRunController });
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        const note = await within(dialog).findByRole("status");
        expect(note.textContent).toContain("No controller on this network manages");
        fireEvent.click(within(note).getByRole("button", { name: "Manage with Polaris" }));
        expect(onManageNatively).toHaveBeenCalledWith("10.0.0.7");
        fireEvent.click(within(note).getByRole("button", { name: "Run full controller" }));
        expect(onRunController).toHaveBeenCalledTimes(1);
        expect(within(dialog).getByText("Not adopted")).toBeTruthy();
    });

    it("does not offer a console without the Network application, and says the access point is managed by nothing", async () => {
        discoverNetworkAction.mockResolvedValue({
            result: found({
                devices: [{ ...AP, factoryDefault: null }],
                controllers: [
                    {
                        address: "10.0.0.30",
                        port: 443,
                        kind: "console",
                        name: "Fixture storage",
                        version: null,
                        network: false
                    }
                ]
            })
        });
        const onManageNatively = vi.fn();
        const dialog = open({ onManageNatively });
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        const list = await within(dialog).findByRole("list", { name: "Controllers" });
        expect(list.textContent).toContain("No Network app");
        expect(within(list).queryByRole("button", { name: /^Use / })).toBeNull();
        const note = await within(dialog).findByRole("status");
        expect(note.textContent).toContain("No controller on this network manages");
        fireEvent.click(within(note).getByRole("button", { name: "Manage with Polaris" }));
        expect(onManageNatively).toHaveBeenCalledTimes(1);
        // The access point itself is adopted from its own row, on its address.
        const devices = within(dialog).getByRole("list", { name: "UniFi devices" });
        fireEvent.click(within(devices).getByRole("button", { name: "Adopt" }));
        expect(onManageNatively).toHaveBeenLastCalledWith("10.0.0.7");
    });

    it("marks a controller already on the list instead of offering it again", async () => {
        discoverNetworkAction.mockResolvedValue({
            result: found({
                controllers: [
                    {
                        address: "10.0.0.1",
                        port: 443,
                        kind: "console",
                        name: "Fixture console",
                        version: null,
                        network: true
                    }
                ]
            })
        });
        const dialog = open({
            existing: [
                {
                    id: "fixture-1",
                    kind: "unifi",
                    name: "Fixture console",
                    host: "10.0.0.1",
                    port: 443,
                    scheme: "https",
                    username: "admin",
                    site: "default",
                    fingerprint: null,
                    unifiOs: true,
                    managed: false,
                    addedAt: "2026-01-01T00:00:00.000Z"
                }
            ]
        });
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        const list = await within(dialog).findByRole("list", { name: "Controllers" });
        expect(list.textContent).toContain("Already added");
        expect(within(list).queryByRole("button", { name: /^Use / })).toBeNull();
    });

    it("says when nothing answered, and a search again asks afresh", async () => {
        discoverNetworkAction.mockResolvedValue({ result: found() });
        const dialog = open();
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        expect(
            await within(dialog).findByText(/No UniFi device or controller answered/)
        ).toBeTruthy();
        fireEvent.click(within(dialog).getByRole("button", { name: "Search again" }));
        await waitFor(() =>
            expect(discoverNetworkAction).toHaveBeenLastCalledWith({ fresh: true })
        );
    });

    it("offers this server's gateway as a router's address, without a search", async () => {
        const dialog = open();
        fireEvent.click(within(dialog).getByRole("button", { name: /MikroTik/ }));
        const use = await within(dialog).findByRole("button", { name: "Use 10.0.0.1" });
        fireEvent.click(use);
        expect((within(dialog).getByLabelText("Address *") as HTMLInputElement).value).toBe(
            "10.0.0.1"
        );
        expect(discoverNetworkAction).not.toHaveBeenCalled();
    });
});
