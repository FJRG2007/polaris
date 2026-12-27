// @vitest-environment jsdom

/**
 * The Wi-Fi page, rendered: a row per network that has Wi-Fi, the search and cuts
 * over them, the dialog a row opens, and saving there applying the plan. The
 * router is a fake set of actions; it is never reached.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wifiFileText } from "@/lib/router/equipment/wifi-file";
import { NO_WIFI_FILTER, wifiRows } from "@/lib/router/equipment/wifi-rows";
import { blankNetwork, type RouterNetwork } from "@/lib/router/equipment/networks";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The share dialog reaches the chat actions, which read the server environment on import.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(app)/router/wifi/share-dialog", () => ({ WifiShareDialog: () => null }));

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
    isolation: false,
    apGroups: [],
    enabled: true,
    hours: null
});
const GUESTS = network(
    "guest001",
    "Guests",
    20,
    {
        ssid: "Visitors",
        security: "wpa2",
        bands: ["2g"],
        hidden: true,
        isolation: true,
        apGroups: [],
        enabled: true,
        hours: null
    },
    "guest"
);
const WIRED = network("wired001", "Office wired", 30, null);

const PLAN = { trunkPorts: ["ether2"], serverPort: null, networks: [HOME, GUESTS, WIRED] };

let readPlan: typeof PLAN = PLAN;
let readKept = ["home0001", "guest001"];

const taken = async (input: unknown) => ({
    result: {
        plan: (input as { plan: unknown }).plan,
        legs: { state: "none", detail: "" },
        wifiPending: false,
        wifiFailed: []
    }
});
const applied = vi.fn<(input: unknown) => Promise<object>>(taken);

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    listEquipmentAction: vi.fn(async () => ({ items: [ROUTER] })),
    readNetworkPlanAction: vi.fn(async () => ({
        plan: readPlan,
        passwordsKept: readKept
    })),
    readWanPlanAction: vi.fn(async () => ({ wan: { lines: [] } })),
    listApGroupsAction: () => apGroups(),
    applyNetworkPlanAction: (input: unknown) => applied(input)
}));

const apGroups = vi.fn(async (): Promise<object> => ({ groups: [], missed: false }));

// Sharing a network is a server action that reads the session; the table only opens its dialog.
vi.mock("@/app/(app)/router/wifi/share-actions", () => ({
    revealWifiAction: vi.fn(),
    listWifiLinksAction: vi.fn(async () => ({ links: [] })),
    createWifiLinkAction: vi.fn(),
    revokeWifiLinkAction: vi.fn()
}));

// Row actions read the session; the table only calls them.
const callerNetworks = vi.fn(async (_routerId: string): Promise<object> => ({ ids: [] }));
const disconnected = vi.fn(async (_input: unknown): Promise<object> => ({ controllers: 1 }));
vi.mock("@/app/(app)/router/wifi/row-actions", () => ({
    callerNetworksAction: (routerId: string) => callerNetworks(routerId),
    disconnectWifiAction: (input: unknown) => disconnected(input)
}));

vi.mock("@/app/(app)/account/step-up-actions", () => ({
    proveStepUpAction: vi.fn()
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
            <button type="button" onClick={() => onSave(initial, "correct horse battery")}>
                Save with password
            </button>
        </div>
    )
}));

const { WifiSection } = await import("@/app/(app)/router/wifi/wifi-view");
// The picker is loaded on demand; loaded here, a slow machine does not time out waiting for it.
await import("@/components/file-picker/choose-files-dialog");

beforeEach(() => {
    readPlan = PLAN;
    readKept = ["home0001", "guest001"];
    applied.mockReset();
    applied.mockImplementation(taken);
    callerNetworks.mockReset();
    callerNetworks.mockResolvedValue({ ids: [] });
    disconnected.mockClear();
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

    it("says when the router has no port to the access points", async () => {
        readPlan = { ...PLAN, trunkPorts: [] };
        open();
        await screen.findByText("Home Wi-Fi");
        expect(
            screen.getByText("Wi-Fi needs the router port your access point is plugged into.")
        ).toBeTruthy();
        expect(screen.getByRole("link", { name: "Choose port" }).getAttribute("href")).toBe(
            "/router/equipment"
        );
    });

    it("keeps an edit the router refused, to apply again", async () => {
        applied.mockImplementationOnce(async () => ({ error: "The router said no" }));
        open();
        fireEvent.click(await screen.findByText("Visitors"));
        fireEvent.click(await screen.findByRole("button", { name: "Save network" }));
        expect(await screen.findByText("The router said no")).toBeTruthy();
        expect(screen.getByText(/Changes not applied yet/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(2));
        const again = applied.mock.calls[1]?.[0] as { plan: { networks: RouterNetwork[] } };
        expect(again.plan.networks.find((one) => one.id === "guest001")?.wifi?.hidden).toBe(true);
        await waitFor(() => expect(screen.queryByText(/Changes not applied yet/)).toBeNull());
    });

    it("holds an edit until every Wi-Fi password it needs is typed", async () => {
        readKept = [];
        open();
        fireEvent.click(await screen.findByText("Visitors"));
        fireEvent.click(await screen.findByRole("button", { name: "Save with password" }));
        expect(await screen.findByText(/Open Home and type the Wi-Fi password/)).toBeTruthy();
        expect(applied).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText("Home Wi-Fi"));
        fireEvent.click(await screen.findByRole("button", { name: "Save with password" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        const sent = applied.mock.calls[0]?.[0] as { wifiPasswords: Record<string, string> };
        expect(Object.keys(sent.wifiPasswords).sort()).toEqual(["guest001", "home0001"]);
    });
});

const sentPlan = (call: number) =>
    (applied.mock.calls[call]?.[0] as { plan: { networks: RouterNetwork[] } }).plan;

describe("the switch", () => {
    const switchOf = (name: string) => screen.findByRole("switch", { name: `Broadcast ${name}` });

    it("switches the network off at once and applies only that change", async () => {
        let release: (value: object) => void = () => undefined;
        applied.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        open();
        const toggle = await switchOf("Home Wi-Fi");
        expect(toggle.getAttribute("aria-checked")).toBe("true");
        fireEvent.click(toggle);
        // Shown before the router answers.
        await waitFor(() =>
            expect(
                screen
                    .getByRole("switch", { name: "Broadcast Home Wi-Fi" })
                    .getAttribute("aria-checked")
            ).toBe("false")
        );
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        const plan = sentPlan(0);
        expect(plan.networks.find((one) => one.id === "home0001")?.wifi?.enabled).toBe(false);
        expect(plan.networks.find((one) => one.id === "guest001")?.wifi?.enabled).toBe(true);
        release(await taken({ plan }));
        await waitFor(() =>
            expect(
                screen
                    .getByRole("switch", { name: "Broadcast Home Wi-Fi" })
                    .getAttribute("aria-checked")
            ).toBe("false")
        );
        expect(screen.getByText("Paused")).toBeTruthy();
    });

    it("goes back to on when the router refuses", async () => {
        applied.mockImplementationOnce(async () => ({ error: "The router said no" }));
        open();
        fireEvent.click(await switchOf("Home Wi-Fi"));
        expect(await screen.findByText("The router said no")).toBeTruthy();
        await waitFor(() =>
            expect(
                screen
                    .getByRole("switch", { name: "Broadcast Home Wi-Fi" })
                    .getAttribute("aria-checked")
            ).toBe("true")
        );
        expect(screen.queryByText("Paused")).toBeNull();
    });

    it("asks first when the operator is connected through that network", async () => {
        callerNetworks.mockResolvedValue({ ids: ["home0001"] });
        open();
        fireEvent.click(await switchOf("Home Wi-Fi"));
        expect(await screen.findByText("Switch off Home Wi-Fi?")).toBeTruthy();
        expect(applied).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() =>
            expect(
                screen
                    .getByRole("switch", { name: "Broadcast Home Wi-Fi" })
                    .getAttribute("aria-checked")
            ).toBe("true")
        );
        expect(applied).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("switch", { name: "Broadcast Home Wi-Fi" }));
        fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    });

    it("is disabled, with the reason, where Polaris does not keep the password", async () => {
        readKept = ["guest001"];
        open();
        const toggle = await switchOf("Home Wi-Fi");
        expect((toggle as HTMLButtonElement).disabled).toBe(true);
        expect(toggle.parentElement?.getAttribute("title")).toBe(
            "Retype the password in Edit first"
        );
    });
});

describe("the row menu", () => {
    const menuOf = async (name: string) => {
        const trigger = await screen.findByRole("button", { name: `Actions for ${name}` });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        return screen.findByRole("menu");
    };
    const names = (menu: HTMLElement) =>
        within(menu)
            .getAllByRole("menuitem")
            .map((item) => item.textContent ?? "");

    it("offers the actions of a network that is on, and nothing that moves the row", async () => {
        open();
        const menu = await menuOf("Home Wi-Fi");
        expect(names(menu).map((one) => one.replace(/(Retype|The).*/, ""))).toEqual([
            "Share Wi-Fi",
            "Show password",
            "Edit Wi-Fi",
            "Open network page",
            "Pause",
            "Schedule hours",
            "Duplicate",
            "Export",
            "Connected devices",
            "Disconnect everyone",
            "Change password",
            "Delete network"
        ]);
        expect(
            within(menu).getByRole("menuitem", { name: "Open network page" }).getAttribute("href")
        ).toBe(
            "/router/networks/home0001?router=0b6f1c0e-5a3d-4c1e-9d7a-000000000001&return=%2Frouter%2Fwifi"
        );
        expect(
            within(menu).getByRole("menuitem", { name: "Connected devices" }).getAttribute("href")
        ).toBe("/router/clients?router=0b6f1c0e-5a3d-4c1e-9d7a-000000000001&network=home0001");
    });

    it("pauses the network from the menu through the same apply", async () => {
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", { name: "Pause" })
        );
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        expect(sentPlan(0).networks.find((one) => one.id === "home0001")?.wifi?.enabled).toBe(
            false
        );
        expect(await screen.findByText("Paused")).toBeTruthy();
    });

    it("says resume for a paused network and cannot disconnect it", async () => {
        readPlan = {
            ...PLAN,
            networks: [{ ...HOME, wifi: { ...HOME.wifi!, enabled: false } }, GUESTS, WIRED]
        };
        open();
        const menu = await menuOf("Home Wi-Fi");
        expect(within(menu).getByRole("menuitem", { name: "Resume" })).toBeTruthy();
        const disconnect = within(menu).getByRole("menuitem", { name: /Disconnect everyone/ });
        expect(disconnect.getAttribute("aria-disabled")).toBe("true");
        expect(disconnect.textContent).toContain("The network is switched off");
    });

    it("opens the dialog on the password with a warning for Change password", async () => {
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", { name: "Change password" })
        );
        expect(await screen.findByText("editing Home")).toBeTruthy();
    });

    it("duplicates into a new network to edit before it is added", async () => {
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", { name: "Duplicate" })
        );
        expect(await screen.findByText("editing Home 2")).toBeTruthy();
        expect(applied).not.toHaveBeenCalled();
    });

    it("exports one network to a file", async () => {
        const saved: Blob[] = [];
        URL.createObjectURL = (blob: Blob | MediaSource) => (saved.push(blob as Blob), "blob:x");
        URL.revokeObjectURL = () => undefined;
        const click = vi
            .spyOn(HTMLAnchorElement.prototype, "click")
            .mockImplementation(() => undefined);
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", { name: "Export" })
        );
        expect(saved).toHaveLength(1);
        expect(click).toHaveBeenCalledTimes(1);
        click.mockRestore();
        expect(saved[0]!.type).toBe("application/json");
    });

    /** Picks a file off this computer in the shared picker the dialog opens. */
    const choose = async (dialog: HTMLElement, body: string) => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Choose file" }));
        const input = await waitFor(() => {
            const found = document.querySelector('input[type="file"]');
            expect(found).toBeTruthy();
            return found!;
        });
        fireEvent.change(input, {
            target: {
                files: [Object.assign(new File([body], "wifi.json"), { text: async () => body })]
            }
        });
        await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeNull());
    };

    it("imports a file: asks for each password, then applies the plan with them", async () => {
        const text = wifiFileText(wifiRows(PLAN as never, "", NO_WIFI_FILTER).slice(0, 1));
        open();
        const trigger = await screen.findByRole("button", { name: "Import and export" });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: "Import" }));
        const dialog = await screen.findByRole("dialog");
        await choose(dialog, "not a file of ours");
        expect(
            await within(dialog).findByText("This is not a Wi-Fi file exported from Polaris.")
        ).toBeTruthy();
        await choose(dialog, text);
        // Its name, VLAN and subnet are taken by the network it came from.
        expect(await within(dialog).findByText("Home Wi-Fi 2")).toBeTruthy();
        const send = within(dialog).getByRole("button", { name: "Import 1 network" });
        fireEvent.click(send);
        expect(applied).not.toHaveBeenCalled();
        fireEvent.change(within(dialog).getByLabelText(/Wi-Fi password/), {
            target: { value: "a long enough one" }
        });
        fireEvent.click(send);
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        const added = sentPlan(0).networks.at(-1)!;
        expect(added.wifi?.ssid).toBe("Home Wi-Fi 2");
        expect(JSON.stringify(applied.mock.calls[0]![0])).toContain("a long enough one");
    });

    const importing = async (text: string) => {
        open();
        const trigger = await screen.findByRole("button", { name: "Import and export" });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(await screen.findByRole("menuitem", { name: "Import" }));
        const dialog = await screen.findByRole("dialog");
        await choose(dialog, text);
        return dialog;
    };

    it("warns of a portal and access point groups that do not come in", async () => {
        const guests = {
            ...GUESTS,
            portal: { mode: "codes" },
            wifi: { ...GUESTS.wifi!, apGroups: ["floor1"] }
        };
        const dialog = await importing(wifiFileText([guests] as never));
        expect(await within(dialog).findByText(/Its guest portal is not in the file/)).toBeTruthy();
        expect(
            await within(dialog).findByText(/every access point will broadcast it/)
        ).toBeTruthy();
    });

    it("holds a network back while its access point groups cannot be read", async () => {
        apGroups.mockResolvedValueOnce({ groups: [], missed: true });
        const floor = { ...HOME, wifi: { ...HOME.wifi!, security: "open", apGroups: ["floor1"] } };
        const dialog = await importing(wifiFileText([floor] as never));
        const again = await within(dialog).findByRole("button", { name: "Try again" });
        expect(within(dialog).queryByText(/every access point will broadcast it/)).toBeNull();
        const send = within(dialog).getByRole("button", { name: "Import 1 network" });
        fireEvent.click(send);
        expect(applied).not.toHaveBeenCalled();
        apGroups.mockResolvedValueOnce({
            groups: [{ id: "floor1", name: "Floor 1", devices: 2 }],
            missed: false
        });
        fireEvent.click(again);
        await waitFor(() => expect(send.getAttribute("aria-disabled")).toBe("false"));
        fireEvent.click(send);
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        expect(sentPlan(0).networks.at(-1)!.wifi?.apGroups).toEqual(["floor1"]);
    });

    it("draws only part of a file of hundreds of networks", async () => {
        const many = Array.from({ length: 400 }, (_, index) => ({
            ...HOME,
            vlan: 100 + index,
            cidr: `10.${100 + (index >> 8)}.${index % 256}.0/24`,
            gateway: `10.${100 + (index >> 8)}.${index % 256}.1`,
            wifi: { ...HOME.wifi!, ssid: `Room ${index}` }
        }));
        const dialog = await importing(wifiFileText(many as never));
        expect(await within(dialog).findByText("Room 0")).toBeTruthy();
        expect(within(dialog).getByRole("button", { name: "Import 400 networks" })).toBeTruthy();
        expect(within(dialog).getAllByRole("listitem").length).toBeLessThan(60);
    });

    it("cannot export an imported network the router refused", async () => {
        applied.mockImplementationOnce(async () => ({ error: "The router said no" }));
        const open = { ...HOME, wifi: { ...HOME.wifi!, ssid: "Lobby", security: "open" } };
        const dialog = await importing(wifiFileText([open] as never));
        fireEvent.click(await within(dialog).findByRole("button", { name: "Import 1 network" }));
        expect(await screen.findByText("The router said no")).toBeTruthy();
        const item = within(await menuOf("Lobby")).getByRole("menuitem", { name: /Export/ });
        expect(item.getAttribute("aria-disabled")).toBe("true");
        expect(item.textContent).toContain("The router does not have it yet");
    });

    it("saves weekly hours through the apply", async () => {
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", { name: "Schedule hours" })
        );
        fireEvent.click(await screen.findByRole("button", { name: "Save hours" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        expect(sentPlan(0).networks.find((one) => one.id === "home0001")?.wifi?.hours).toEqual({
            days: ["mon", "tue", "wed", "thu", "fri"],
            from: "08:00",
            to: "22:00"
        });
    });

    it("disconnects everyone only after it is confirmed", async () => {
        open();
        fireEvent.click(
            within(await menuOf("Home Wi-Fi")).getByRole("menuitem", {
                name: "Disconnect everyone"
            })
        );
        expect(await screen.findByText("Disconnect everyone on Home Wi-Fi?")).toBeTruthy();
        expect(disconnected).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
        await waitFor(() =>
            expect(disconnected).toHaveBeenCalledWith({
                routerId: ROUTER.id,
                networkId: "home0001"
            })
        );
    });
});

describe("deleting a network", () => {
    const deleteFrom = async () => {
        const trigger = await screen.findByRole("button", { name: "Actions for Visitors" });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(
            within(await screen.findByRole("menu")).getByRole("menuitem", {
                name: "Delete network"
            })
        );
    };

    it("names what stops working and deletes nothing until it is confirmed", async () => {
        open();
        await deleteFrom();
        expect(await screen.findByText("Delete Visitors?")).toBeTruthy();
        expect(screen.getByText(/The Wi-Fi Visitors stops broadcasting\./)).toBeTruthy();
        expect(
            screen.getByText(/VLAN 20 and its subnet 10\.99\.20\.0\/24 are removed\./)
        ).toBeTruthy();
        expect(applied).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(applied).not.toHaveBeenCalled();
    });

    it("applies the plan without the network once confirmed, and the row goes", async () => {
        open();
        await deleteFrom();
        fireEvent.click(await screen.findByRole("button", { name: "Delete network" }));
        await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
        expect(sentPlan(0).networks.map((one) => one.id)).toEqual(["home0001", "wired001"]);
        await waitFor(() => expect(screen.queryByText("Visitors")).toBeNull());
    });

    it("keeps the row when the router refuses", async () => {
        applied.mockImplementationOnce(async () => ({ error: "The router said no" }));
        open();
        await deleteFrom();
        fireEvent.click(await screen.findByRole("button", { name: "Delete network" }));
        expect(await screen.findByText("The router said no")).toBeTruthy();
        await waitFor(() => expect(screen.getByText("Visitors")).toBeTruthy());
    });
});
