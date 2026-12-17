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
    waitFor
} from "@testing-library/react";
import { SessionScopeProvider } from "@/components/session-scope";
import { EMPTY_WAN_PLAN, readWanDraft } from "@/lib/router/equipment/wan";
import { EMPTY_NETWORK_PLAN, readNetworkDraft } from "@/lib/router/equipment/networks";

const actions = vi.hoisted(() => ({
    readNetworkPlanAction: vi.fn(),
    applyNetworkPlanAction: vi.fn(),
    guessServerPortAction: vi.fn(),
    guessTrunkPortsAction: vi.fn()
}));
vi.mock("@/app/(app)/router/equipment/actions", () => actions);
vi.mock("@/app/(app)/router/equipment/portal-dialog", () => ({ PortalDialog: () => null }));
vi.mock("next/link", () => ({
    default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>
}));

const { NetworksPanel } = await import("@/app/(app)/router/equipment/networks-panel");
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

const APPLIED = { ...DRAFT, networks: [{ ...DRAFT.networks[0]!, name: "Office" }] };

const keyOf = (id: string, account = "") => `polaris.router-draft.v1:${account}:networks:${id}`;
const draw = (id: string, places = false) =>
    render(<NetworksPanel routerId={id} ports={PORTS} homeAutomationOnly={places} />, {
        wrapper: MessagesWrapper
    });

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
    });
});

describe("the port to the Polaris server", () => {
    const reached = readNetworkDraft({
        ...EMPTY_NETWORK_PLAN,
        trunkPorts: ["ether9"],
        networks: [{ ...HOME, wifi: null, polarisReach: true }]
    })!;

    it("is found by itself for a change being made", async () => {
        actions.guessServerPortAction.mockResolvedValue({ guess: { port: "ether1", state: "ok" } });
        keep("v1", EMPTY_NETWORK_PLAN, reached);
        draw("v1");
        await waitFor(() =>
            expect(JSON.parse(localStorage.getItem(keyOf("v1"))!).plan.serverPort).toBe("ether1")
        );
    });

    it("never turns opening the screen into a change", async () => {
        actions.readNetworkPlanAction.mockResolvedValue({ plan: reached, passwordsKept: [] });
        draw("v2");
        expect(await screen.findByText("Home")).toBeTruthy();
        expect(actions.guessServerPortAction).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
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
            peerDns: null
        };
        expect(readWanDraft({ ...EMPTY_WAN_PLAN, lines: [line] })?.lines).toEqual([line]);
        expect(readWanDraft({ mode: "failover", lines: [{ id: "a1" }] })).toBeNull();
    });
});
