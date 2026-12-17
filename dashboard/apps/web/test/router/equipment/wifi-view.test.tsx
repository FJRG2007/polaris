// @vitest-environment jsdom

/**
 * The Wi-Fi page, rendered: a row per network that has Wi-Fi, the search and cuts
 * over them, the dialog a row opens, and saving there applying the plan. The
 * router is a fake set of actions; it is never reached.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_WIFI_FILTER, wifiRows } from "@/lib/router/equipment/wifi-rows";
import { blankNetwork, type RouterNetwork } from "@/lib/router/equipment/networks";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ROUTER = {
    id: "0b6f1c0e-5a3d-4c1e-9d7a-000000000001",
    kind: "routeros",
    name: "Core router"
};

const network = (
    id: string,
    name: string,
    vlan: number,
    wifi: RouterNetwork["wifi"],
    role: RouterNetwork["role"] = "trusted"
): RouterNetwork => ({
    ...blankNetwork(null),
    id,
    name,
    vlan,
    role,
    wifi,
    cidr: `10.99.${vlan}.0/24`,
    gateway: `10.99.${vlan}.1`
});

const HOME = network("home0001", "Home", 10, {
    ssid: "Home Wi-Fi",
    security: "wpa2wpa3",
    bands: [],
    hidden: false,
    isolation: false
});
const GUESTS = network(
    "guest001",
    "Guests",
    20,
    { ssid: "Visitors", security: "wpa2", bands: ["2g"], hidden: true, isolation: true },
    "guest"
);
const WIRED = network("wired001", "Office wired", 30, null);

const PLAN = { trunkPorts: [], serverPort: null, networks: [HOME, GUESTS, WIRED] };

const applied = vi.fn(async (input: unknown) => ({
    result: {
        plan: (input as { plan: unknown }).plan,
        legs: { state: "none", detail: "" },
        wifiPending: false,
        wifiFailed: []
    }
}));

vi.mock("@/app/(app)/router/equipment/actions", () => ({
    listEquipmentAction: vi.fn(async () => ({ items: [ROUTER] })),
    readNetworkPlanAction: vi.fn(async () => ({
        plan: PLAN,
        passwordsKept: ["home0001", "guest001"]
    })),
    readWanPlanAction: vi.fn(async () => ({ wan: { lines: [] } })),
    applyNetworkPlanAction: (input: unknown) => applied(input)
}));

// The dialog has its own tests: here it is the way a row's network is edited and saved.
vi.mock("@/app/(app)/router/equipment/network-dialog", () => ({
    NetworkDialog: ({
        initial,
        onSave
    }: {
        initial: RouterNetwork;
        onSave: (network: RouterNetwork, password: string | null) => void;
    }) => (
        <div role="dialog" aria-label="Network dialog">
            <span>{`editing ${initial.name}`}</span>
            <button
                type="button"
                onClick={() =>
                    onSave(
                        initial.wifi
                            ? { ...initial, wifi: { ...initial.wifi, hidden: true } }
                            : initial,
                        null
                    )
                }
            >
                Save network
            </button>
        </div>
    )
}));

const { WifiSection } = await import("@/app/(app)/router/wifi/wifi-view");

beforeEach(() => {
    applied.mockClear();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 960, 640)
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ error: "offline" }), { status: 200 }))
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const open = () => render(<WifiSection />, { wrapper: MessagesWrapper });

describe("the rows", () => {
    it("lists the networks that have Wi-Fi and leaves out the wired one", () => {
        expect(wifiRows(PLAN, "", NO_WIFI_FILTER).map((one) => one.name)).toEqual([
            "Home",
            "Guests"
        ]);
    });

    it("cuts by security, band, role and hidden", () => {
        const cut = (filter: Partial<typeof NO_WIFI_FILTER>) =>
            wifiRows(PLAN, "", { ...NO_WIFI_FILTER, ...filter }).map((one) => one.name);
        expect(cut({ security: "wpa2" })).toEqual(["Guests"]);
        // No band chosen is 2.4 and 5 GHz.
        expect(cut({ band: "5g" })).toEqual(["Home"]);
        expect(cut({ band: "2g" })).toEqual(["Home", "Guests"]);
        expect(cut({ role: "guest" })).toEqual(["Guests"]);
        expect(cut({ visibility: "hidden" })).toEqual(["Guests"]);
        expect(cut({ visibility: "visible" })).toEqual(["Home"]);
    });
});

describe("the page", () => {
    it("shows each Wi-Fi network with its network, security, bands and flags", async () => {
        open();
        expect(await screen.findByText("Home Wi-Fi")).toBeTruthy();
        expect(screen.getByText("Visitors")).toBeTruthy();
        expect(screen.queryByText("Office wired")).toBeNull();
        expect(screen.getByText("VLAN 20")).toBeTruthy();
        expect(screen.getByText("2.4 GHz, 5 GHz")).toBeTruthy();
        expect(screen.getAllByText("Hidden").length).toBe(2);
        expect(screen.getByText("Isolated")).toBeTruthy();
    });

    it("narrows the rows as the search is typed", async () => {
        open();
        await screen.findByText("Home Wi-Fi");
        fireEvent.change(screen.getByLabelText("Search by Wi-Fi name or network"), {
            target: { value: "visit" }
        });
        await waitFor(() => expect(screen.queryByText("Home Wi-Fi")).toBeNull(), {
            timeout: 2000
        });
        expect(screen.getByText("Visitors")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Search by Wi-Fi name or network"), {
            target: { value: "zzz" }
        });
        expect(
            await screen.findByText("No Wi-Fi network matches", {}, { timeout: 2000 })
        ).toBeTruthy();
    });

    it("opens the network's dialog from a row and applies the plan on save", async () => {
        open();
        fireEvent.click(await screen.findByText("Visitors"));
        expect(await screen.findByText("editing Guests")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Save network" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        const sent = applied.mock.calls[0]?.[0] as {
            routerId: string;
            plan: { networks: RouterNetwork[] };
        };
        expect(sent.routerId).toBe(ROUTER.id);
        expect(sent.plan.networks.map((one) => one.id)).toEqual([
            "home0001",
            "guest001",
            "wired001"
        ]);
        expect(await screen.findByText(/applied/i)).toBeTruthy();
    });

    it("opens a new network with Wi-Fi from the add button", async () => {
        open();
        await screen.findByText("Home Wi-Fi");
        fireEvent.click(screen.getByRole("button", { name: "Add Wi-Fi network" }));
        expect(await screen.findByRole("dialog", { name: "Network dialog" })).toBeTruthy();
    });
});
