// @vitest-environment jsdom

/**
 * The stored equipment paints with the page: no device has to answer first, and
 * one that never does holds only its own card.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.setConfig({ testTimeout: 30_000 });

const never = () => new Promise<never>(() => undefined);
const readCardAction = vi.fn<(input: { id: string }) => Promise<unknown>>();
vi.mock("@/app/(app)/router/recommendations/actions", () => ({
    listRecommendationsAction: async () => ({ routers: [] })
}));
vi.mock("@/app/(app)/router/reads", () => ({
    listEquipmentAction: never,
    readSitesAction: never,
    readCardAction
}));

const device = (id: string, name: string, kind: string) => ({
    id,
    kind,
    name,
    host: "198.51.100.1",
    port: 443,
    scheme: "https",
    username: "admin",
    site: "default",
    fingerprint: null,
    unifiOs: false,
    managed: false,
    addedAt: "2026-01-01T00:00:00.000Z"
});

const ITEMS = [
    device("0190f1c2-0000-7000-8000-0000000000a1", "Core", "routeros"),
    device("0190f1c2-0000-7000-8000-0000000000a2", "Wireless", "unifi")
];

async function open() {
    vi.resetModules();
    const { MessagesWrapper } = await import("../setup/i18n");
    const { OverviewSection } = await import("@/app/(app)/router/overview-view");
    render(<OverviewSection initial={{ items: ITEMS as never }} />, { wrapper: MessagesWrapper });
}

afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    vi.clearAllMocks();
});

describe("Router equipment list", () => {
    it("shows the stored names while every read is still out", async () => {
        readCardAction.mockImplementation(never);
        await open();
        expect(screen.getByText("Core")).toBeTruthy();
        expect(screen.getByText("Wireless")).toBeTruthy();
    });

    it("fills one card while another device never answers", async () => {
        readCardAction.mockImplementation(({ id }) =>
            id === ITEMS[0]!.id
                ? never()
                : Promise.resolve({
                      card: {
                          kind: "controller",
                          accessPoints: [
                              {
                                  mac: "02:00:00:00:00:01",
                                  name: "Lobby",
                                  model: "U6",
                                  state: "offline",
                                  clients: null
                              }
                          ],
                          accessPointsTotal: 1,
                          online: 0,
                          clients: 0,
                          wifiNetworks: 1,
                          alerts: []
                      }
                  })
        );
        await open();
        expect(await screen.findByText("Lobby")).toBeTruthy();
        expect(screen.getByText("Core")).toBeTruthy();
    });
});
