// @vitest-environment jsdom

/**
 * A network added and not applied is still there after leaving the screen, says
 * it is not on the router, and waits for its Wi-Fi password, which the browser
 * never keeps. A draft made over another plan is not offered back.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
const { usePlanDraft } = await import("@/app/(app)/router/equipment/plan-draft");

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
const DRAFT = readNetworkDraft({ ...EMPTY_NETWORK_PLAN, trunkPorts: ["ether9"], networks: [HOME] })!;
const PORTS = ["ether1", "ether9"].map((name) => ({
    name,
    running: true,
    disabled: false,
    comment: "",
    cage: null,
    sfp: false,
    addresses: []
})) as never;

const keyOf = (id: string) => `polaris.router-draft.v1:networks:${id}`;
const keep = (id: string, base: unknown, plan: unknown) =>
    localStorage.setItem(keyOf(id), JSON.stringify({ base: JSON.stringify(base), plan }));
const draw = (id: string) =>
    render(<NetworksPanel routerId={id} ports={PORTS} />, { wrapper: MessagesWrapper });

/** Changes a draft on mount, as a form does. */
function Typing({ saved, next }: { saved: unknown; next: unknown }) {
    const [draft, change] = usePlanDraft<unknown>("networks:typed", saved, readNetworkDraft);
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
        removeItem: (key: string) => void held.delete(key)
    };
}

beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    actions.readNetworkPlanAction.mockResolvedValue({ plan: EMPTY_NETWORK_PLAN, passwordsKept: [] });
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("networks that were not applied", () => {
    it("come back, marked, and wait for the Wi-Fi password", async () => {
        keep("r1", EMPTY_NETWORK_PLAN, DRAFT);
        draw("r1");
        expect(await screen.findByText("Home")).toBeTruthy();
        expect(screen.getByText("Not applied yet")).toBeTruthy();
        expect(screen.getByRole("alert").textContent).toContain("Open Home and type the Wi-Fi password");
        expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
    });

    it("are dropped when the router was changed since", async () => {
        keep("r2", { ...EMPTY_NETWORK_PLAN, trunkPorts: ["ether3"] }, DRAFT);
        draw("r2");
        await waitFor(() => expect(localStorage.getItem(keyOf("r2"))).toBeNull());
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

describe("what a kept draft may hold", () => {
    it("keeps networks that clash with each other, and nothing the form could not write", () => {
        const clash = { ...DRAFT, networks: [DRAFT.networks[0]!, { ...DRAFT.networks[0]!, id: "other1" }] };
        expect(readNetworkDraft(clash)).toEqual(clash);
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
