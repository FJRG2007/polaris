// @vitest-environment jsdom

/**
 * The Router landing: a card per piece of equipment with its lines, networks and a
 * Guests and codes action on portal networks; the two ways in when nothing is set
 * up; and a sentence, with the way out, when the list cannot be read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// Each test loads the screen afresh, which is slow the first time.
vi.setConfig({ testTimeout: 30_000 });

const listEquipmentAction = vi.fn();
const readCardAction = vi.fn();
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions")),
    ...(await import("@/app/(app)/router/overview-actions")),
    ...(await import("@/app/(app)/router/sites/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({ listEquipmentAction }));
vi.mock("@/app/(app)/router/overview-actions", () => ({ readCardAction }));
vi.mock("@/app/(app)/router/equipment/portal-dialog", () => ({
    PortalDialog: ({ networkName }: { networkName: string }) => (
        <div role="dialog">{`Portal of ${networkName}`}</div>
    )
}));
const readSitesAction = vi.fn(async () => ({ sites: [], routers: [] as unknown[] }));
vi.mock("@/app/(app)/router/sites/actions", () => ({ readSitesAction }));

const ROUTER = {
    id: "0190f1c2-0000-7000-8000-0000000000a1",
    kind: "routeros",
    name: "Core",
    host: "198.51.100.1",
    port: 443,
    scheme: "https",
    username: "admin",
    site: "default",
    fingerprint: null,
    unifiOs: false,
    managed: false,
    addedAt: "2026-01-01T00:00:00.000Z"
};

const CARD = {
    kind: "router",
    board: "CCR2004",
    version: "7.16",
    uptime: "3d",
    mode: "failover",
    lines: [
        { name: "Fiber", interface: "ether1", address: "198.51.100.2/24", state: "active" },
        { name: "Starlink", interface: "ether2", address: null, state: "down" }
    ],
    linesTotal: 2,
    networks: [
        { id: "lan", name: "Office", vlan: 10, ssid: "office", clients: 7, portal: null },
        { id: "gst", name: "Guests", vlan: 20, ssid: "guests", clients: 2, portal: "both" }
    ],
    networksTotal: 2,
    clients: 9,
    alerts: [{ code: "lineDown", name: "Starlink" }]
};

/** A fresh module each time: the reads keep their last answer for the tab. */
async function open() {
    vi.resetModules();
    const { MessagesWrapper } = await import("../setup/i18n");
    const { OverviewSection } = await import("@/app/(app)/router/overview-view");
    render(<OverviewSection />, { wrapper: MessagesWrapper });
}

beforeEach(() => {
    readSitesAction.mockResolvedValue({ sites: [], routers: [] });
});

afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    vi.clearAllMocks();
});

describe("OverviewSection", () => {
    it("shows each router with its lines, networks and device counts", async () => {
        listEquipmentAction.mockResolvedValue({ items: [ROUTER] });
        readCardAction.mockResolvedValue({ card: CARD });
        await open();
        expect(await screen.findByText("Fiber")).toBeTruthy();
        expect(screen.getByText("In use")).toBeTruthy();
        expect(screen.getByText("Down")).toBeTruthy();
        expect(screen.getByText("Office")).toBeTruthy();
        expect(screen.getByText("7 devices")).toBeTruthy();
        expect(screen.getByText("Starlink is down.")).toBeTruthy();
        expect(screen.getByText("1 thing to check")).toBeTruthy();
        expect(readCardAction).toHaveBeenCalledWith({ id: ROUTER.id });
    });

    it("links a network to its page and opens Guests and codes on a portal network", async () => {
        listEquipmentAction.mockResolvedValue({ items: [ROUTER] });
        readCardAction.mockResolvedValue({ card: CARD });
        await open();
        const link = (await screen.findByRole("link", { name: "Office" })) as HTMLAnchorElement;
        expect(link.getAttribute("href")).toContain(`/router/networks/lan?router=${ROUTER.id}`);
        const buttons = screen.getAllByRole("button", { name: "Guests and codes" });
        expect(buttons).toHaveLength(1);
        fireEvent.click(buttons[0] as HTMLElement);
        expect(await screen.findByText("Portal of Guests")).toBeTruthy();
    });

    it("paints the card header before the device answers", async () => {
        listEquipmentAction.mockResolvedValue({ items: [ROUTER] });
        readCardAction.mockReturnValue(new Promise(() => undefined));
        await open();
        expect(await screen.findByRole("link", { name: "Core" })).toBeTruthy();
        expect(screen.queryByText("Fiber")).toBeNull();
    });

    it("says why one router could not be read, with a way to try again", async () => {
        listEquipmentAction.mockResolvedValue({ items: [ROUTER] });
        readCardAction.mockResolvedValue({ error: "The router did not answer." });
        await open();
        expect(await screen.findByText("The router did not answer.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it("offers both ways in when nothing is set up", async () => {
        listEquipmentAction.mockResolvedValue({ items: [] });
        await open();
        const connect = await screen.findByRole("link", { name: /Connect a router you own/ });
        expect(connect.getAttribute("href")).toBe("/router/equipment");
        const linux = screen.getByRole("link", { name: /Use a Linux machine as router/ });
        expect(linux.getAttribute("href")).toBe("/router/linux");
    });

    it("says when the list cannot be read instead of showing the empty state", async () => {
        listEquipmentAction.mockResolvedValue({ error: "Something went wrong." });
        await open();
        await waitFor(() => expect(screen.getByText("Something went wrong.")).toBeTruthy());
        expect(screen.queryByText("Nothing set up yet")).toBeNull();
    });

    it("lists a Linux machine acting as router with its own link", async () => {
        listEquipmentAction.mockResolvedValue({ items: [] });
        readSitesAction.mockResolvedValue({
            sites: [],
            routers: [
                {
                    ref: "host:0190f1c2-0000-7000-8000-0000000000b2",
                    siteId: "s",
                    kind: "host",
                    name: "pi-gateway",
                    address: "192.0.2.5",
                    targetId: "0190f1c2-0000-7000-8000-0000000000b2"
                }
            ]
        });
        await open();
        const open_ = await screen.findByRole("link", { name: "Open" });
        expect(open_.getAttribute("href")).toBe(
            "/router/linux?host=0190f1c2-0000-7000-8000-0000000000b2"
        );
        expect(screen.queryByText("Nothing set up yet")).toBeNull();
    });
});
