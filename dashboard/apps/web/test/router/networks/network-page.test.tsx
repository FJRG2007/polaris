// @vitest-environment jsdom

/**
 * A router network on its own page: the fields the dialog had, saving applying the
 * same plan through the same action, a new network starting blank, a network that is
 * gone, and the ways out asking first when there are unsaved changes. The router is
 * a fake set of actions; it is never reached.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blankNetwork, type RouterNetwork } from "@/lib/router/equipment/networks";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-000000000001";

const HOME: RouterNetwork = {
    ...blankNetwork(null),
    id: "home0001",
    name: "Home",
    vlan: 10,
    cidr: "10.99.10.0/24",
    gateway: "10.99.10.1",
    wifi: {
        ssid: "Home Wi-Fi",
        security: "wpa2wpa3",
        bands: [],
        hidden: false,
        isolation: false,
        apGroups: []
    }
};
const PLAN = { trunkPorts: ["ether2"], serverPort: null, networks: [HOME] };

const actions = vi.hoisted(() => ({
    readNetworkPlanAction: vi.fn(),
    readWanPlanAction: vi.fn(async () => ({ wan: { lines: [] } })),
    listApGroupsAction: vi.fn(async () => ({ groups: [], missed: false })),
    applyNetworkPlanAction: vi.fn()
}));
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions")),
    ...(await import("@/app/(app)/router/access-actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => actions);
vi.mock("@/app/(app)/router/wifi/share-actions", () => ({
    revealWifiAction: vi.fn(),
    listWifiLinksAction: vi.fn(async () => ({ links: [] })),
    createWifiLinkAction: vi.fn(),
    revokeWifiLinkAction: vi.fn()
}));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/lib/session", () => ({}));
// The access sections read their own actions, which need a server: not what this page test is about.
vi.mock("@/app/(app)/router/access-actions", () => ({
    readNetworkAccessAction: vi.fn(() => new Promise(() => undefined)),
    listGrantsAction: vi.fn(() => new Promise(() => undefined))
}));
vi.mock("@/lib/use-password-safety", () => ({ usePasswordBreached: () => false }));
vi.mock("next/navigation", () => ({
    usePathname: () => "/router/networks/home0001",
    useRouter: () => ({ push: navigation.push, replace: navigation.replace }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("next/link", () => ({
    default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    )
}));

const { NetworkPage } = await import("@/app/(app)/router/networks/network-page");
const { networkHref, safeReturn } = await import("@/app/(app)/router/networks/network-links");

/** jsdom here has no working `localStorage`: a plain in-memory one. */
function memoryStorage() {
    const held = new Map<string, string>();
    return {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value),
        removeItem: (key: string) => void held.delete(key),
        key: (index: number) => [...held.keys()][index] ?? null,
        get length() {
            return held.size;
        }
    };
}

beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    navigation.push.mockReset();
    navigation.replace.mockReset();
    actions.readNetworkPlanAction.mockReset();
    actions.readNetworkPlanAction.mockResolvedValue({ plan: PLAN, passwordsKept: ["home0001"] });
    actions.applyNetworkPlanAction.mockReset();
    actions.applyNetworkPlanAction.mockImplementation(async ({ plan }: { plan: unknown }) => ({
        result: {
            plan,
            legs: { state: "none", detail: "" },
            wifiPending: false,
            wifiFailed: []
        }
    }));
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ error: "offline" }), { status: 200 }))
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const open = (networkId = "home0001", kindHome = false) =>
    render(
        <NetworkPage
            routerId={ROUTER_ID}
            networkId={networkId}
            kindHome={kindHome}
            homeView={false}
            backTo="/router/equipment"
        />,
        { wrapper: MessagesWrapper }
    );

const field = (id: string) => document.querySelector(`#${id}`) as HTMLInputElement;

describe("an existing network", () => {
    it("opens with every field the dialog had, filled from the plan", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        expect(field("net-name").value).toBe("Home");
        expect(field("net-vlan").value).toBe("10");
        expect(field("net-cidr").value).toBe("10.99.10.0/24");
        expect(field("net-gateway").value).toBe("10.99.10.1");
        expect(field("net-ssid").value).toBe("Home Wi-Fi");
        expect(screen.getByRole("heading", { name: /Network.*Home/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    });

    it("offers the saved Wi-Fi password to share", async () => {
        open();
        expect(await screen.findByRole("button", { name: "Share Wi-Fi" })).toBeTruthy();
    });

    it("applies the plan with the change through the same action as the panel", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.change(field("net-name"), { target: { value: "Office" } });
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        await waitFor(() => expect(actions.applyNetworkPlanAction).toHaveBeenCalledTimes(1));
        const [sent] = actions.applyNetworkPlanAction.mock.calls[0]! as [
            { routerId: string; plan: { networks: RouterNetwork[] }; allowFiltering: boolean }
        ];
        expect(sent.routerId).toBe(ROUTER_ID);
        expect(sent.plan.networks.map((one) => [one.id, one.name])).toEqual([
            ["home0001", "Office"]
        ]);
        expect(sent.allowFiltering).toBe(false);
        await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/router/equipment"));
    });

    it("stays, with what went wrong, when the router refuses", async () => {
        actions.applyNetworkPlanAction.mockResolvedValue({ error: "The router said no." });
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.change(field("net-name"), { target: { value: "Office" } });
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        expect(await screen.findByText("The router said no.")).toBeTruthy();
        expect(navigation.push).not.toHaveBeenCalled();
        expect(field("net-name").value).toBe("Office");
    });

    it("does not apply a network that fails validation", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.change(field("net-vlan"), { target: { value: "9999" } });
        const apply = screen.getByRole("button", { name: "Apply" });
        expect(apply.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(apply);
        expect(actions.applyNetworkPlanAction).not.toHaveBeenCalled();
    });

    it("goes back without asking when nothing changed", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(navigation.push).toHaveBeenCalledWith("/router/equipment");
    });

    it("asks before leaving with changes, and stays when told to", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.change(field("net-name"), { target: { value: "Office" } });
        fireEvent.click(screen.getByRole("button", { name: "Back to networks" }));
        const asked = await screen.findByRole("dialog");
        expect(navigation.push).not.toHaveBeenCalled();
        fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(navigation.push).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Back to networks" }));
        fireEvent.click(
            within(await screen.findByRole("dialog")).getByRole("button", { name: "Leave" })
        );
        await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/router/equipment"));
    });

    it("warns the browser while there are unsaved changes, and not after they are undone", async () => {
        open();
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        const warned = () => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect(warned()).toBe(false);
        fireEvent.change(field("net-name"), { target: { value: "Office" } });
        await waitFor(() => expect(warned()).toBe(true));
        fireEvent.change(field("net-name"), { target: { value: "Home" } });
        await waitFor(() => expect(warned()).toBe(false));
    });
});

describe("a new network", () => {
    it("starts blank and cannot be applied until it has a name", async () => {
        open("new");
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        expect(screen.getByRole("heading", { name: "New network" })).toBeTruthy();
        expect(field("net-name").value).toBe("");
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
        fireEvent.change(field("net-name"), { target: { value: "Cameras" } });
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "false"
        );
    });

    it("is added after the existing ones when applied", async () => {
        open("new");
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        fireEvent.change(field("net-name"), { target: { value: "Cameras" } });
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        await waitFor(() => expect(actions.applyNetworkPlanAction).toHaveBeenCalledTimes(1));
        const [sent] = actions.applyNetworkPlanAction.mock.calls[0]! as [
            { plan: { networks: RouterNetwork[] } }
        ];
        expect(sent.plan.networks.map((one) => one.name)).toEqual(["Home", "Cameras"]);
    });

    it("is the home automation network when asked for, with its Wi-Fi on", async () => {
        open("new", true);
        await waitFor(() => expect(field("net-name")).not.toBeNull());
        expect(field("net-name").value).toBe("Home automation");
        expect(field("net-ssid")).not.toBeNull();
    });
});

describe("a network that is not there", () => {
    it("says so and leads back to the list", async () => {
        open("gone0001");
        expect(
            await screen.findByText("This network is not in the router's plan any more.", {
                exact: false
            })
        ).toBeTruthy();
        const back = screen.getByRole("link", { name: "Back to networks" });
        expect(back.getAttribute("href")).toBe("/router/equipment");
        expect(document.querySelector("#net-name")).toBeNull();
    });
});

describe("the address of the page", () => {
    it("names the router, and where to come back to", () => {
        expect(networkHref("r1", "new", { back: "/router/equipment" })).toBe(
            "/router/networks/new?router=r1&return=%2Frouter%2Fequipment"
        );
        expect(networkHref("r1", "abc", { home: true, homeView: true })).toBe(
            "/router/networks/abc?router=r1&kind=iot&view=scoped"
        );
    });

    it("only returns to a path of this application", () => {
        expect(safeReturn("/places/network", "/router/equipment")).toBe("/places/network");
        expect(safeReturn("//evil.example", "/router/equipment")).toBe("/router/equipment");
        expect(safeReturn("https://evil.example/", "/router/equipment")).toBe("/router/equipment");
        expect(safeReturn(null, "/router/equipment")).toBe("/router/equipment");
    });
});
