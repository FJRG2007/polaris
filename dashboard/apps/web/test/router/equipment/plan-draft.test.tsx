// @vitest-environment jsdom

/**
 * A network added and not applied is still there after leaving the screen, says
 * it is not on the router, and waits for its Wi-Fi password, which the browser
 * never keeps. A draft made over another plan is not offered back.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    act,
    cleanup,
    fireEvent,
    render,
    renderHook,
    screen,
    waitFor,
    within
} from "@testing-library/react";
import { SessionScopeProvider } from "@/components/session-scope";
import { EMPTY_WAN_PLAN, readWanDraft } from "@/lib/router/equipment/wan";
import { EMPTY_NETWORK_PLAN, readNetworkDraft } from "@/lib/router/equipment/networks";

// The share dialog reaches the chat actions, which read the server environment on import.
vi.mock("@/app/(app)/router/wifi/share-dialog", () => ({ WifiShareDialog: () => null }));

const actions = vi.hoisted(() => ({
    readNetworkPlanAction: vi.fn(),
    readWanPlanAction: vi.fn(async () => ({ wan: { lines: [] } })),
    listApGroupsAction: vi.fn(async () => ({ groups: [], missed: false })),
    applyNetworkPlanAction: vi.fn(),
    guessServerPortAction: vi.fn(),
    guessTrunkPortsAction: vi.fn(),
    readJoinAlertsAction: vi.fn(async () => ({ choices: {} })),
    setJoinAlertAction: vi.fn(async () => ({}))
}));
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => actions);
vi.mock("@/app/(app)/router/wifi/share-actions", () => ({
    revealWifiAction: vi.fn(),
    listWifiLinksAction: vi.fn(async () => ({ links: [] })),
    createWifiLinkAction: vi.fn(),
    revokeWifiLinkAction: vi.fn()
}));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
// The network page's access sections read their own actions: not what this test is about.
vi.mock("@/app/(app)/router/access-actions", () => ({
    readNetworkAccessAction: vi.fn(() => new Promise(() => undefined)),
    listGrantsAction: vi.fn(() => new Promise(() => undefined))
}));
vi.mock("@/app/(app)/router/equipment/portal-dialog", () => ({ PortalDialog: () => null }));
vi.mock("@/lib/use-password-safety", () => ({ usePasswordBreached: () => false }));
vi.mock("next/link", () => ({
    default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    )
}));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
    usePathname: () => "/router/equipment",
    useRouter: () => ({ push: navigation.push }),
    useSearchParams: () => new URLSearchParams()
}));

const { NetworksPanel } = await import("@/app/(app)/router/equipment/networks-panel");
const { NetworkPage } = await import("@/app/(app)/router/networks/network-page");
const { forgetPlanDrafts, usePlanDraft } = await import("@/app/(app)/router/equipment/plan-draft");

const HOME = {
    id: "home1",
    name: "Home",
    vlan: 10,
    cidr: "10.10.0.0/24",
    gateway: "10.10.0.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Casa", security: "wpa2" }
};
const DRAFT = readNetworkDraft({
    ...EMPTY_NETWORK_PLAN,
    trunkPorts: ["ether9"],
    networks: [HOME]
})!;
const PORTS = ["ether1", "ether9"].map((name) => ({
    name,
    running: true,
    disabled: false,
    comment: "",
    cage: null,
    sfp: false,
    addresses: []
})) as never;

/** The server found on ether1, which the router joins with ether9. */
const SERVER = {
    port: "ether1",
    state: "ok",
    members: ["ether1", "ether9"].map((name) => ({ interface: name, bridge: "bridge" }))
};
/** The same, with ether9 on no bridge. */
const APART = { ...SERVER, members: SERVER.members.slice(0, 1) };

const APPLIED = { ...DRAFT, networks: [{ ...DRAFT.networks[0]!, name: "Office" }] };

const keyOf = (id: string, account = "") => `polaris.router-draft.v1:${account}:networks:${id}`;
let last = { id: "", places: false };
const draw = (id: string, places = false) => {
    last = { id, places };
    return render(<NetworksPanel routerId={id} ports={PORTS} homeAutomationOnly={places} />, {
        wrapper: MessagesWrapper
    });
};

/**
 * Adds the home automation network the way it is now: the link opens the network's
 * page, the page applies it, and the panel is what is found on coming back.
 */
async function addHome() {
    const link = await screen.findByRole("link", { name: /home automation/i });
    const url = new URL(link.getAttribute("href")!, "http://polaris.test");
    expect(url.pathname).toBe("/router/networks/new");
    cleanup();
    navigation.push.mockClear();
    const sent = actions.applyNetworkPlanAction.mock.calls.length;
    render(
        <NetworkPage
            routerId={url.searchParams.get("router")!}
            networkId="new"
            kindHome={url.searchParams.get("kind") === "iot"}
            homeView={url.searchParams.get("view") === "scoped"}
            backTo={url.searchParams.get("return") ?? "/router/equipment"}
        />,
        { wrapper: MessagesWrapper }
    );
    const form = (await waitFor(() => {
        const field = document.querySelector("#net-password");
        expect(field).not.toBeNull();
        return field!.closest("form")!;
    })) as HTMLFormElement;
    for (const id of ["net-password", "net-password-repeat"])
        fireEvent.change(form.querySelector(`#${id}`)!, { target: { value: "made-up-pass-1" } });
    fireEvent.click(within(form).getByRole("button", { name: "Apply" }));
    // Applied it leaves the page; refused or failed it stays with what went wrong.
    await waitFor(() =>
        expect(
            navigation.push.mock.calls.length > 0 ||
                actions.applyNetworkPlanAction.mock.calls.length > sent
        ).toBe(true)
    );
    await act(async () => undefined);
    cleanup();
    draw(last.id, last.places);
}

/** Leaves `plan` unapplied over `base`, through the hook the panels use. */
function keep(id: string, base: unknown, plan: unknown, typed?: string) {
    const { result, unmount } = renderHook(() =>
        usePlanDraft<unknown>(`networks:${id}`, base, readNetworkDraft, true)
    );
    act(() => result.current[1](plan, typed));
    unmount();
}
const draftOf = (id: string, base: unknown, confirmed = true, account = "") =>
    renderHook(
        (props: { base: unknown; confirmed: boolean }) =>
            usePlanDraft<unknown>(`networks:${id}`, props.base, readNetworkDraft, props.confirmed),
        {
            initialProps: { base, confirmed },
            wrapper: ({ children }) => (
                <SessionScopeProvider userId={account}>{children}</SessionScopeProvider>
            )
        }
    );

/** Changes a draft on mount, as a form does. */
function Typing({ saved, next }: { saved: unknown; next: unknown }) {
    const [draft, change] = usePlanDraft<unknown>("networks:typed", saved, readNetworkDraft, true);
    return (
        <button type="button" onClick={() => change(next)}>
            {draft ? "changed" : "untouched"}
        </button>
    );
}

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
    actions.guessServerPortAction.mockResolvedValue({
        guess: { port: null, state: "ok", members: [] }
    });
    vi.stubGlobal("localStorage", memoryStorage());
    actions.readNetworkPlanAction.mockResolvedValue({
        plan: EMPTY_NETWORK_PLAN,
        passwordsKept: []
    });
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("networks that were not applied", () => {
    it("come back, marked, and wait for the Wi-Fi password", async () => {
        keep("r1", EMPTY_NETWORK_PLAN, DRAFT);
        draw("r1");
        expect(await screen.findByText("Home")).toBeTruthy();
        expect(screen.getByText("Not applied yet")).toBeTruthy();
        expect(screen.getByRole("alert").textContent).toContain(
            "Open Home and type the Wi-Fi password"
        );
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
    });

    it("are dropped when the router was changed since", async () => {
        keep("r2", { ...EMPTY_NETWORK_PLAN, trunkPorts: ["ether3"] }, DRAFT);
        draw("r2");
        expect(await screen.findByText(/were dropped/)).toBeTruthy();
        expect(localStorage.getItem(keyOf("r2"))).toBeNull();
        expect(screen.queryByText("Home")).toBeNull();
    });

    it("are kept as they are typed, and forgotten once they say nothing new", async () => {
        const { rerender } = render(<Typing saved={EMPTY_NETWORK_PLAN} next={DRAFT} />);
        screen.getByRole("button").click();
        expect(await screen.findByText("changed")).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(keyOf("typed"))!).plan).toEqual(DRAFT);
        rerender(<Typing saved={EMPTY_NETWORK_PLAN} next={null} />);
        screen.getByRole("button").click();
        expect(await screen.findByText("untouched")).toBeTruthy();
        expect(localStorage.getItem(keyOf("typed"))).toBeNull();
    });
});

describe("the port to the access point", () => {
    const untrunked = { ...DRAFT, trunkPorts: [] };

    it("is checked by itself, and says where the access point is", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        keep("r3", EMPTY_NETWORK_PLAN, untrunked);
        draw("r3");
        expect(await screen.findByText("Your access point is on ether9.")).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(keyOf("r3"))!).plan.trunkPorts).toEqual(["ether9"]);
    });

    it("is asked for when it is not found", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: [] });
        keep("r4", EMPTY_NETWORK_PLAN, untrunked);
        draw("r4");
        expect(await screen.findByText(/Wi-Fi needs the port to your access point/)).toBeTruthy();
        expect(actions.guessTrunkPortsAction).toHaveBeenCalledTimes(1);
        expect(await screen.findByText("Not found.")).toBeTruthy();
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        fireEvent.click(screen.getByRole("button", { name: "Find it" }));
        expect(await screen.findByText("Your access point is on ether9.")).toBeTruthy();
    });

    it("is looked for again after the change is discarded", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        draw("r5");
        await addHome();
        expect(await screen.findByText("Your access point is on ether9.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Discard" }));
        expect(screen.queryByText("Your access point is on ether9.")).toBeNull();
        await addHome();
        expect(await screen.findByText("Your access point is on ether9.")).toBeTruthy();
        expect(actions.guessTrunkPortsAction).toHaveBeenCalledTimes(2);
    });

    it("stays unchecked once somebody unchecks it", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        actions.readNetworkPlanAction.mockResolvedValue({ plan: DRAFT, passwordsKept: ["home1"] });
        draw("r6");
        fireEvent.click(await screen.findByRole("button", { name: /ether9/, pressed: true }));
        expect(await screen.findByText(/Wi-Fi needs the port to your access point/)).toBeTruthy();
        expect(actions.guessTrunkPortsAction).not.toHaveBeenCalled();
    });

    it("is not looked for while nothing is being changed", async () => {
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: untrunked,
            passwordsKept: ["home1"]
        });
        draw("r7");
        expect(await screen.findByText(/Wi-Fi needs the port to your access point/)).toBeTruthy();
        expect(actions.guessTrunkPortsAction).not.toHaveBeenCalled();
    });

    it("is found from Places too, starting from nothing", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        draw("r8", true);
        await addHome();
        expect(await screen.findByText("Your access point is on ether9.")).toBeTruthy();
        // The page's apply failed, so the draft stays; the password it was typed with
        // is not kept, and the panel asks for it again rather than applying without.
        expect(screen.getByRole("alert").textContent).toContain("Home automation");
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
    });

    it("sends Places to Router only when it is not found", async () => {
        actions.guessTrunkPortsAction.mockRejectedValue(new Error("away"));
        draw("r9", true);
        await screen.findByText("No networks yet.", { exact: false });
        expect(screen.queryByText("Choose port")).toBeNull();
        await addHome();
        expect(await screen.findByText("Not found.")).toBeTruthy();
        expect(screen.getByText("Choose port")).toBeTruthy();
    });
});

describe("the port to the Polaris server", () => {
    const reached = readNetworkDraft({
        ...EMPTY_NETWORK_PLAN,
        trunkPorts: ["ether9"],
        networks: [{ ...HOME, wifi: null, polarisReach: true }]
    })!;

    it("is found by itself for a change being made", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: SERVER });
        keep("v1", EMPTY_NETWORK_PLAN, reached);
        draw("v1");
        await waitFor(() =>
            expect(JSON.parse(localStorage.getItem(keyOf("v1"))!).plan.serverPort).toBe("ether1")
        );
    });

    it("is left to choose when a network has it as its own", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: SERVER });
        const own = { ...reached.networks[0]!, accessPorts: ["ether1"] };
        keep("v3", EMPTY_NETWORK_PLAN, { ...reached, networks: [own] });
        draw("v3");
        expect(await screen.findByText(/Choose the port, or Polaris cannot join/)).toBeTruthy();
        expect(await screen.findByRole("button", { name: "Find it" })).toBeTruthy();
        expect(actions.guessServerPortAction).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("alert")).toBeNull();
        expect(JSON.parse(localStorage.getItem(keyOf("v3"))!).plan.serverPort).toBeNull();
    });

    it("is not filled in when the router does not join it with the access point's", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: APART });
        keep("v6", EMPTY_NETWORK_PLAN, reached);
        draw("v6");
        expect(await screen.findByText(/This server is on ether1, which the router/)).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(keyOf("v6"))!).plan.serverPort).toBeNull();
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "false"
        );
    });

    it("is taken back when the access point turns out to be on another bridge", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: APART });
        keep("v7", EMPTY_NETWORK_PLAN, { ...reached, trunkPorts: [] });
        draw("v7");
        const server = () => JSON.parse(localStorage.getItem(keyOf("v7"))!).plan.serverPort;
        await waitFor(() => expect(server()).toBe("ether1"));
        fireEvent.click(screen.getAllByRole("button", { name: /ether9/ })[0]!);
        expect(await screen.findByText(/This server is on ether1, which the router/)).toBeTruthy();
        await waitFor(() => expect(server()).toBeNull());
        await act(async () => undefined);
        expect(server()).toBeNull();
    });

    it("stays when somebody chose it", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: APART });
        keep("v8", EMPTY_NETWORK_PLAN, reached);
        draw("v8");
        await screen.findByText(/This server is on ether1, which the router/);
        fireEvent.click(screen.getAllByRole("button", { name: /ether1/ }).at(-1)!);
        await act(async () => undefined);
        expect(JSON.parse(localStorage.getItem(keyOf("v8"))!).plan.serverPort).toBe("ether1");
    });

    it("is replaced by a search somebody asks for", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: SERVER });
        keep("v4", EMPTY_NETWORK_PLAN, { ...reached, serverPort: "ether9" });
        draw("v4");
        fireEvent.click(await screen.findByRole("button", { name: "Find it" }));
        await waitFor(() =>
            expect(JSON.parse(localStorage.getItem(keyOf("v4"))!).plan.serverPort).toBe("ether1")
        );
    });

    it("stays once somebody asked for it, though it was filled in by itself before", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: APART });
        keep("v9", EMPTY_NETWORK_PLAN, { ...reached, trunkPorts: [] });
        draw("v9");
        const server = () => JSON.parse(localStorage.getItem(keyOf("v9"))!).plan.serverPort;
        await waitFor(() => expect(server()).toBe("ether1"));
        fireEvent.click(screen.getAllByRole("button", { name: "Find it" }).at(-1)!);
        await waitFor(() => expect(actions.guessServerPortAction).toHaveBeenCalledTimes(2));
        await act(async () => undefined);
        fireEvent.click(screen.getAllByRole("button", { name: /ether9/ })[0]!);
        await screen.findByText(/This server is on ether1, which the router/);
        await act(async () => undefined);
        expect(server()).toBe("ether1");
    });

    it("keeps the port chosen while the search ran, even the same one again", async () => {
        let answer: (value: object) => void = () => undefined;
        actions.guessServerPortAction.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        keep("v10", EMPTY_NETWORK_PLAN, { ...reached, serverPort: "ether9" });
        draw("v10");
        fireEvent.click(await screen.findByRole("button", { name: "Find it" }));
        const server = () => JSON.parse(localStorage.getItem(keyOf("v10"))!).plan.serverPort;
        const pick = () =>
            fireEvent.click(screen.getAllByRole("button", { name: /ether9/ }).at(-1)!);
        pick();
        await waitFor(() => expect(server()).toBeNull());
        pick();
        await waitFor(() => expect(server()).toBe("ether9"));
        await act(async () => answer({ guess: SERVER }));
        expect(server()).toBe("ether9");
    });

    it("is not chosen once nothing needs it any more", async () => {
        let answer: (value: object) => void = () => undefined;
        actions.guessServerPortAction.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const applied = { ...reached, networks: [{ ...reached.networks[0]!, name: "Old" }] };
        keep("v5", applied, reached);
        actions.readNetworkPlanAction.mockResolvedValue({ plan: applied, passwordsKept: [] });
        draw("v5");
        await waitFor(() => expect(actions.guessServerPortAction).toHaveBeenCalledTimes(1));
        fireEvent.click(await screen.findByRole("button", { name: /remove|delete/i }));
        const dialog = screen.queryByRole("dialog");
        if (dialog) fireEvent.click(within(dialog).getByRole("button", { name: /remove|delete/i }));
        await waitFor(() =>
            expect(JSON.parse(localStorage.getItem(keyOf("v5"))!).plan.networks).toEqual([])
        );
        await act(async () => answer({ guess: SERVER }));
        expect(JSON.parse(localStorage.getItem(keyOf("v5"))!).plan.serverPort).toBeNull();
    });

    it("never turns opening the screen into a change", async () => {
        actions.readNetworkPlanAction.mockResolvedValue({ plan: reached, passwordsKept: [] });
        draw("v2");
        expect(await screen.findByText("Home")).toBeTruthy();
        expect(actions.guessServerPortAction).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    });
});

describe("giving a network a port of its own", () => {
    const WIRED = {
        id: "wired1",
        name: "Wired",
        vlan: 20,
        cidr: "10.20.0.0/24",
        gateway: "10.20.0.1",
        dhcp: true,
        role: "trusted",
        internet: true,
        accessPorts: ["ether1"],
        wifi: null
    };

    it("warns that the wired network can be cut, the first time a network gets one", async () => {
        const plan = readNetworkDraft({ ...EMPTY_NETWORK_PLAN, networks: [WIRED] })!;
        keep("f1", EMPTY_NETWORK_PLAN, plan);
        draw("f1");
        fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText(/can cut the whole wired network/)).toBeTruthy();
        expect(within(dialog).getByText(/the router undoes the change by itself/)).toBeTruthy();
    });

    it("never repeats the warning once the bridge already filters for it", async () => {
        const saved = readNetworkDraft({ ...EMPTY_NETWORK_PLAN, networks: [WIRED] })!;
        const renamed = { ...saved, networks: [{ ...WIRED, name: "Wired office" }] };
        keep("f2", saved, renamed);
        actions.readNetworkPlanAction.mockResolvedValue({ plan: saved, passwordsKept: [] });
        draw("f2");
        fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).queryByText(/can cut the whole wired network/)).toBeNull();
        expect(within(dialog).getByText(/the router undoes the change by itself/)).toBeTruthy();
    });
});

describe("a network saved on its page", () => {
    it("is applied right away, with its Wi-Fi password, and no second button to press", async () => {
        actions.guessTrunkPortsAction.mockResolvedValue({ ports: ["ether9"] });
        actions.applyNetworkPlanAction.mockImplementation(async ({ plan }) => ({
            result: {
                plan,
                legs: { state: "none", detail: "" },
                wifiPending: false,
                wifiFailed: []
            }
        }));
        draw("s1");
        await addHome();
        await waitFor(() => expect(actions.applyNetworkPlanAction).toHaveBeenCalledTimes(1));
        const [sent] = actions.applyNetworkPlanAction.mock.calls[0]!;
        expect(sent.plan.networks.map((one: { wifi: { ssid: string } }) => one.wifi.ssid)).toEqual([
            "Home automation"
        ]);
        expect(Object.values(sent.wifiPasswords)).toEqual(["made-up-pass-1"]);
        await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/router/equipment"));
        expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});

describe("a router that stopped filtering", () => {
    it("asks before turning it back on, and sends nothing else when refused", async () => {
        const change = { ...DRAFT, networks: [{ ...HOME, name: "Renamed" }] };
        keep("g1", DRAFT, readNetworkDraft(change), "made-up-pass-1");
        actions.readNetworkPlanAction.mockResolvedValue({ plan: DRAFT, passwordsKept: ["home1"] });
        actions.applyNetworkPlanAction.mockResolvedValueOnce({ error: "x", code: "filteringOff" });
        draw("g1");
        const apply = async () => {
            fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
            const asked = await screen.findByRole("dialog");
            fireEvent.click(within(asked).getByRole("button", { name: "Apply" }));
        };
        await apply();
        const again = await screen.findByText(/which can cut the whole wired network/);
        expect(actions.applyNetworkPlanAction).toHaveBeenCalledTimes(1);
        actions.applyNetworkPlanAction.mockResolvedValueOnce({ error: "stop" });
        fireEvent.click(
            within(again.closest("[role=dialog]") as HTMLElement).getByRole("button", {
                name: "Apply"
            })
        );
        await waitFor(() => expect(actions.applyNetworkPlanAction).toHaveBeenCalledTimes(2));
        expect(
            actions.applyNetworkPlanAction.mock.calls.map(([sent]) => sent.allowFiltering)
        ).toEqual([false, true]);
    });
});

describe("a draft made on Router", () => {
    it("is not what Places shows or applies", async () => {
        keep("p1", APPLIED, { ...APPLIED, networks: [] });
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: APPLIED,
            passwordsKept: ["home1"]
        });
        draw("p1", true);
        expect(await screen.findByText("No networks yet.", { exact: false })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
        expect(localStorage.getItem(keyOf("p1"))).not.toBeNull();
    });
});

describe("a changed Wi-Fi password", () => {
    it("is asked for again, though the router has an older one", async () => {
        keep("w1", APPLIED, DRAFT, "home1");
        expect(localStorage.getItem(keyOf("w1"))).toContain("home1");
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: APPLIED,
            passwordsKept: ["home1"]
        });
        draw("w1");
        expect((await screen.findByRole("alert")).textContent).toContain("Open Home");
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        expect(actions.applyNetworkPlanAction).not.toHaveBeenCalled();
    });

    it("is not asked for when only the rest changed", async () => {
        keep("w2", APPLIED, DRAFT);
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: APPLIED,
            passwordsKept: ["home1"]
        });
        draw("w2");
        expect(await screen.findByText("Home")).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
    });
});

describe("a draft over an old copy of the plan", () => {
    it("leaves the screen when the server answers with another plan", () => {
        keep("s1", EMPTY_NETWORK_PLAN, DRAFT);
        const { result, rerender } = draftOf("s1", EMPTY_NETWORK_PLAN, false);
        expect(result.current[0]).toEqual(DRAFT);
        rerender({ base: APPLIED, confirmed: true });
        expect(result.current[0]).toBeNull();
        expect(localStorage.getItem(keyOf("s1"))).toBeNull();
    });

    it("never costs the one made over the newer plan", () => {
        keep("s2", APPLIED, DRAFT);
        const { result, rerender } = draftOf("s2", EMPTY_NETWORK_PLAN, false);
        expect(result.current[0]).toBeNull();
        act(() => result.current[1]({ ...EMPTY_NETWORK_PLAN, trunkPorts: ["ether1"] }));
        rerender({ base: APPLIED, confirmed: true });
        expect(result.current[0]).toEqual(DRAFT);
    });
});

describe("a draft in two tabs", () => {
    const OTHER = { ...DRAFT, trunkPorts: ["ether1"] };

    it("outlives the other tab throwing its own away", () => {
        const first = draftOf("t1", EMPTY_NETWORK_PLAN);
        act(() => first.result.current[1](DRAFT));
        const second = draftOf("t1", EMPTY_NETWORK_PLAN);
        act(() => second.result.current[1](OTHER));
        act(() => first.result.current[1](null));
        expect(first.result.current[0]).toBeNull();
        expect(JSON.parse(localStorage.getItem(keyOf("t1"))!).plan).toEqual(OTHER);
        act(() => second.result.current[1](null));
        expect(localStorage.getItem(keyOf("t1"))).toBeNull();
    });

    it("outlives the other tab applying its own, which says nothing was dropped", () => {
        const first = draftOf("t2", EMPTY_NETWORK_PLAN);
        act(() => first.result.current[1](DRAFT));
        const second = draftOf("t2", EMPTY_NETWORK_PLAN);
        act(() => second.result.current[1](OTHER));
        act(() => {
            first.rerender({ base: DRAFT, confirmed: true });
            first.result.current[1](null);
        });
        expect(first.result.current[0]).toBeNull();
        expect(first.result.current[3]).toBe(false);
        expect(JSON.parse(localStorage.getItem(keyOf("t2"))!).plan).toEqual(OTHER);

        second.rerender({ base: DRAFT, confirmed: true });
        expect(second.result.current[0]).toBeNull();
        expect(second.result.current[3]).toBe(true);
        expect(localStorage.getItem(keyOf("t2"))).toBeNull();
    });

    it("outlives the other tab losing its own to a change on the router", () => {
        const first = draftOf("t3", EMPTY_NETWORK_PLAN);
        act(() => first.result.current[1](DRAFT));
        const second = draftOf("t3", EMPTY_NETWORK_PLAN);
        act(() => second.result.current[1](OTHER));
        first.rerender({ base: APPLIED, confirmed: true });
        expect(first.result.current[0]).toBeNull();
        expect(first.result.current[3]).toBe(true);
        expect(JSON.parse(localStorage.getItem(keyOf("t3"))!).plan).toEqual(OTHER);
    });
});

describe("a draft storage has no room for", () => {
    it("is announced too when the plan under it changes, and not when it is thrown away", () => {
        vi.stubGlobal("localStorage", {
            ...memoryStorage(),
            setItem: () => {
                throw new Error("full");
            }
        });
        const { result, rerender } = draftOf("n1", EMPTY_NETWORK_PLAN);
        act(() => result.current[1](DRAFT));
        expect(result.current[0]).toEqual(DRAFT);
        rerender({ base: APPLIED, confirmed: true });
        expect(result.current[0]).toBeNull();
        expect(result.current[3]).toBe(true);

        act(() => result.current[1](DRAFT));
        expect(result.current[3]).toBe(false);
        act(() => result.current[1](null));
        rerender({ base: EMPTY_NETWORK_PLAN, confirmed: true });
        expect(result.current[3]).toBe(false);
    });
});

describe("how long a draft is kept", () => {
    it("is 30 days, for its own account, without the plan it was made over", () => {
        const { result, unmount } = draftOf("k1", APPLIED, true, "ana");
        act(() => result.current[1](DRAFT));
        unmount();
        expect(localStorage.getItem(keyOf("k1", "ana"))).not.toContain("Office");
        expect(draftOf("k1", APPLIED, true, "luis").result.current[0]).toBeNull();
        expect(draftOf("k1", APPLIED, true, "ana").result.current[0]).toEqual(DRAFT);
        cleanup();
        vi.useFakeTimers({ now: Date.now() + 31 * 24 * 60 * 60 * 1000, toFake: ["Date"] });
        draftOf("another", APPLIED);
        expect(localStorage.length).toBe(0);
    });

    it("ends when the router is removed", () => {
        keep("g1", APPLIED, DRAFT);
        keep("g2", APPLIED, DRAFT);
        forgetPlanDrafts("g1");
        expect(localStorage.getItem(keyOf("g1"))).toBeNull();
        expect(localStorage.getItem(keyOf("g2"))).not.toBeNull();
    });
});

describe("what a kept draft may hold", () => {
    it("keeps networks that clash with each other, and nothing the form could not write", () => {
        const clash = {
            ...DRAFT,
            networks: [DRAFT.networks[0]!, { ...DRAFT.networks[0]!, id: "other1" }]
        };
        expect(readNetworkDraft(clash)).toEqual(clash);
        const bare = { ...clash, networks: [HOME, { ...HOME, id: "other1" }] };
        expect(readNetworkDraft(bare)?.networks[1]).toMatchObject({
            dnsServers: [],
            reservations: []
        });
        expect(readNetworkDraft({ ...DRAFT, trunkPorts: ['ether9"; /system reset'] })).toBeNull();
        expect(readNetworkDraft("text")).toBeNull();
    });

    it("keeps an internet line half typed", () => {
        const line = {
            id: "a1",
            name: "",
            interface: "ether3",
            addressing: "static",
            gateway: null,
            probe: "",
            weight: 1,
            distance: null,
            clampMss: false,
            peerDns: null,
            pppoe: null,
            ipv6: false
        };
        expect(readWanDraft({ ...EMPTY_WAN_PLAN, lines: [line] })?.lines).toEqual([line]);
        expect(readWanDraft({ mode: "failover", lines: [{ id: "a1" }] })).toBeNull();
    });
});

describe("the home network in Places", () => {
    const IOT = {
        ...HOME,
        id: "netb",
        name: "Devices",
        vlan: 40,
        cidr: "10.11.0.0/24",
        gateway: "10.11.0.1",
        role: "iot",
        wifi: { ssid: "Devices", security: "wpa2" }
    };
    const plan = (homeOn: string) =>
        readNetworkDraft({
            ...EMPTY_NETWORK_PLAN,
            trunkPorts: ["ether9"],
            serverPort: "ether1",
            networks: [HOME, IOT].map((one) => ({
                ...one,
                polarisReach: true,
                homeAutomation: one.id === homeOn
            }))
        })!;

    it("says a trusted network picked as the home one is not where smart devices belong", async () => {
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: plan("home1"),
            passwordsKept: ["home1", "netb"]
        });
        draw("r-home", true);
        expect(await screen.findByText(/Home is a trusted network/)).toBeTruthy();
        expect(screen.getByLabelText("Network for home devices")).toBeTruthy();
        // The port grid is the router's, and Places has no ports to draw in it.
        expect(screen.queryByText("Port to this Polaris server")).toBeNull();
    });

    it("says nothing more when the home network is the home automation one", async () => {
        actions.readNetworkPlanAction.mockResolvedValue({
            plan: plan("netb"),
            passwordsKept: ["home1", "netb"]
        });
        draw("r-iot", true);
        expect(await screen.findByLabelText("Network for home devices")).toBeTruthy();
        expect(screen.queryByText(/is a trusted network/)).toBeNull();
    });
});
