// @vitest-environment jsdom

/**
 * The Clients screen, rendered: the list from the server's page, the search sent to
 * the server, the sheet a row opens, and the actions in it. The server is a fake
 * fetch; the router is never reached.
 */

import { MessagesWrapper } from "../../../setup/i18n";
import { rowMenuTrigger } from "@polaris/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/** A router of its own for each test: the screen keeps the last list it read per router. */
let routerNumber = 0;
const router = () => ({
    id: `0b6f1c0e-5a3d-4c1e-9d7a-${String(routerNumber).padStart(12, "0")}`,
    kind: "routeros",
    name: "Core router"
});

// The screen reads the link's router and network from the address.
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined }),
    useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions")),
    ...(await import("@/app/(app)/router/clients/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    listEquipmentAction: vi.fn(async () => ({ items: [router()] }))
}));

// A store of this test's own: the runtime's may be missing or shared between files.
const kept = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, String(value)),
        removeItem: (key: string) => void kept.delete(key),
        clear: () => kept.clear()
    }
});
const block = vi.fn(async (..._input: unknown[]) => ({ outcome: "applied" }));
const rename = vi.fn(async (..._input: unknown[]) => ({ outcome: "applied" }));
const limit = vi.fn(async (..._input: unknown[]) => ({ outcome: "applied" }));
const fixed = vi.fn(async (..._input: unknown[]): Promise<object> => ({ outcome: "applied" }));
const kick = vi.fn(async (..._input: unknown[]): Promise<object> => ({ outcome: "wifi" }));
const timeOut = vi.fn(async (..._input: unknown[]): Promise<object> => ({ outcome: "applied" }));
const bulk = vi.fn(async (..._input: unknown[]): Promise<object> => ({ result: null }));
const all = vi.fn(async (..._input: unknown[]): Promise<object> => ({ items: [] }));
vi.mock("@/app/(app)/router/clients/actions", () => ({
    bulkClientsAction: (input: unknown) => bulk(input),
    bulkJobAction: vi.fn(),
    exportClientsAction: vi.fn(async () => ({ csv: "" })),
    selectableClientsAction: (...input: unknown[]) => all(...input),
    kickClientAction: (input: unknown) => kick(input),
    timeoutClientAction: (input: unknown) => timeOut(input),
    blockClientAction: (input: unknown) => block(input),
    renameClientAction: (input: unknown) => rename(input),
    limitClientAction: (input: unknown) => limit(input),
    fixedClientAction: (input: unknown) => fixed(input),
    restrictClientAction: vi.fn(async () => ({ outcome: "applied" })),
    assignPolicyAction: vi.fn(async () => ({ outcome: "applied" })),
    savePolicyAction: vi.fn(async () => ({ outcome: "applied" })),
    deletePolicyAction: vi.fn(async () => ({ outcome: "applied" })),
    listPoliciesAction: vi.fn(async () => ({ items: [], capped: 0, cappedMax: 96 }))
}));

const { ClientsSection } = await import("@/app/(app)/router/clients/clients-view");

const client = (overrides: Record<string, unknown> = {}) => ({
    mac: "AA:11:22:33:44:01",
    name: "Kitchen display",
    customName: "Kitchen display",
    hostName: "display-01",
    vendor: "Raspberry Pi",
    privateMac: false,
    ip: "10.99.20.20",
    network: { id: "lan1", name: "Office", vlan: 20, cidr: "10.99.20.0/24" },
    path: { kind: "wired", port: "ether4", vlan: 20 },
    online: true,
    lastSeen: "2026-12-16T12:00:00.000Z",
    firstSeen: "2026-11-01T08:00:00.000Z",
    bytes: null,
    fixed: false,
    blocked: false,
    timeoutUntil: null,
    limit: null,
    ips: ["10.99.20.20"],
    ip6: [],
    interface: "vlan20",
    restriction: null,
    policy: null,
    device: { kind: "server", os: "Linux", model: "Raspberry Pi", basis: "maker" },
    classId: "",
    lease: null,
    self: false,
    ...overrides
});

const PHONE = client({
    mac: "AA:11:22:33:44:02",
    name: "",
    customName: "",
    hostName: "",
    vendor: null,
    privateMac: true,
    ip: "10.99.20.21",
    path: {
        kind: "wifi",
        ap: "Hall AP",
        apMac: "aa:00:00:00:00:01",
        ssid: "Office Wi-Fi",
        band: "5",
        signal: -61
    },
    online: false,
    ips: ["10.99.20.21"],
    interface: null,
    device: { kind: "unknown", os: null, model: null, basis: null }
});

function page(items: unknown[], extra: Record<string, unknown> = {}) {
    return {
        items,
        next: null,
        matching: items.length,
        total: items.length,
        online: items.filter((one) => (one as { online: boolean }).online).length,
        networks: [{ id: "lan1", name: "Office", vlan: 20, cidr: "10.99.20.0/24" }],
        limited: false,
        readAt: "2026-12-16T12:00:00.000Z",
        ...extra
    };
}

const asked: string[] = [];
let answer: (url: URL) => unknown;

beforeEach(() => {
    routerNumber += 1;
    window.localStorage.clear();
    asked.length = 0;
    block.mockClear();
    kick.mockClear();
    timeOut.mockClear();
    rename.mockClear();
    limit.mockClear();
    fixed.mockClear();
    answer = () => page([client(), PHONE]);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 960, 640)
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => {
            asked.push(input);
            return new Response(JSON.stringify(answer(new URL(input, "http://polaris.test"))), {
                status: 200
            });
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const open = () => render(<ClientsSection />, { wrapper: MessagesWrapper });

/**
 * The screen draws the routers and the list kept from the test before, then
 * swaps to this test's own router - a new key, so the whole list remounts. A row
 * touched in between is gone with its menu, so wait for this router's own read.
 */
async function openListed() {
    open();
    await waitFor(() => expect(asked.some((url) => url.includes(router().id))).toBe(true));
    return screen.findByText("Kitchen display");
}

describe("the list", () => {
    it("shows each device with its maker, address, network and how it is connected", async () => {
        open();
        expect(await screen.findByText("Kitchen display")).toBeTruthy();
        expect(screen.getByText(/Raspberry Pi$/)).toBeTruthy();
        expect(screen.getByText("10.99.20.20")).toBeTruthy();
        expect(screen.getAllByText("Office").length).toBeGreaterThan(0);
        expect(screen.getByText("Port ether4")).toBeTruthy();
        // A device with no name is listed as that, with the reason its maker is missing.
        expect(screen.getByText("Unnamed device")).toBeTruthy();
        expect(screen.getByText("Private address")).toBeTruthy();
        expect(screen.getByText(/Office Wi-Fi on Hall AP - 5 GHz - -61 dBm/)).toBeTruthy();
        expect(screen.getByText(/^2 of 2 devices, 1 online/)).toBeTruthy();
    });

    it("asks the server for the filters instead of filtering what it holds", async () => {
        open();
        await screen.findByText("Kitchen display");
        fireEvent.change(screen.getByLabelText("Search by name, address, MAC or maker"), {
            target: { value: "  pi " }
        });
        await waitFor(() => expect(asked.some((url) => url.includes("q=pi"))).toBe(true), {
            timeout: 2000
        });
        fireEvent.click(screen.getByRole("radio", { name: "Wi-Fi" }));
        await waitFor(() => expect(asked.at(-1)).toContain("via=wifi"));
    });

    it("says when nothing matches and offers to clear the filters", async () => {
        answer = (url) => (url.searchParams.get("q") ? page([]) : page([client()]));
        open();
        await screen.findByText("Kitchen display");
        fireEvent.change(screen.getByLabelText("Search by name, address, MAC or maker"), {
            target: { value: "zzz" }
        });
        expect(await screen.findByText("No device matches")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
        expect(await screen.findByText("Kitchen display")).toBeTruthy();
    });

    it("says there are no devices yet when the router lists none", async () => {
        answer = () => page([]);
        open();
        expect(await screen.findByText("No devices yet")).toBeTruthy();
    });

    it("asks for the next page by itself as the end of the list comes into view", async () => {
        answer = (url) =>
            url.searchParams.get("cursor")
                ? page([PHONE], { matching: 2, total: 2 })
                : page([client()], { next: "CURSOR", matching: 2, total: 2 });
        open();
        await screen.findByText("Kitchen display");
        await screen.findByText("Unnamed device");
        expect(asked.some((url) => url.includes("cursor=CURSOR"))).toBe(true);
        expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("does not ask again and again for a next page that failed", async () => {
        const first = page([client()], { next: "CURSOR", matching: 2, total: 2 });
        vi.stubGlobal(
            "fetch",
            vi.fn(async (input: string) => {
                asked.push(input);
                return input.includes("cursor=CURSOR")
                    ? new Response(JSON.stringify({ error: "Polaris could not reach it." }), {
                          status: 502
                      })
                    : new Response(JSON.stringify(first), { status: 200 });
            })
        );
        open();
        expect(await screen.findByText("Polaris could not reach it.")).toBeTruthy();
        await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
        const tries = () => asked.filter((url) => url.includes("cursor=CURSOR")).length;
        expect(tries()).toBe(1);
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        await waitFor(() => expect(tries()).toBe(2));
    });

    it("marks the device the operator is using, and says what kind each is", async () => {
        answer = () => page([client({ self: true })]);
        open();
        expect(await screen.findByText("This device")).toBeTruthy();
        expect(screen.getAllByRole("img", { name: "Raspberry Pi" }).length).toBeGreaterThan(0);
    });

    it("says a router that would not share every list gave a partial answer", async () => {
        answer = () => page([client()], { limited: true });
        open();
        expect(await screen.findByText(/would not share every list/)).toBeTruthy();
    });

    it("shows what failed, with a way to try again", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(
                async () =>
                    new Response(JSON.stringify({ error: "Polaris could not reach it." }), {
                        status: 502
                    })
            )
        );
        open();
        expect(await screen.findByText("Polaris could not reach it.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });
});

describe("a row's menu", () => {
    const menuOf = async (name: string) => {
        const trigger = await screen.findByRole("button", { name: `Actions for ${name}` });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        return screen.findByRole("menu");
    };

    it("sits on every row, so a right-click finds it", async () => {
        await openListed();
        const rows = screen.getAllByRole("listitem");
        for (const row of rows) expect(row.querySelectorAll("[data-menu-trigger]")).toHaveLength(1);
        expect(rowMenuTrigger(rows[0]!.querySelector("button")!)).toBe(
            rows[0]!.querySelector("[data-menu-trigger]")
        );
    });

    it("blocks after the same question the sheet asks", async () => {
        await openListed();
        const menu = await menuOf("Kitchen display");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Ban device" }));
        await screen.findByText("Ban this device?");
        const confirmButtons = screen.getAllByRole("button", { name: "Ban device" });
        await act(async () => fireEvent.click(confirmButtons.at(-1)!));
        expect(block).toHaveBeenCalledWith({
            routerId: router().id,
            mac: "AA:11:22:33:44:01",
            blocked: true,
            confirmSelf: false
        });
    });

    it("says when the ban did not reach the Wi-Fi controller", async () => {
        block.mockResolvedValueOnce({ outcome: "wifiMissed" });
        await openListed();
        const menu = await menuOf("Kitchen display");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Ban device" }));
        await screen.findByText("Ban this device?");
        const confirmButtons = screen.getAllByRole("button", { name: "Ban device" });
        await act(async () => fireEvent.click(confirmButtons.at(-1)!));
        expect(await screen.findByText("The Wi-Fi controller did not apply it")).toBeTruthy();
    });

    it("kicks once confirmed", async () => {
        await openListed();
        const menu = await menuOf("Kitchen display");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Kick device" }));
        await screen.findByText("Kick Kitchen display?");
        expect(kick).not.toHaveBeenCalled();
        await act(async () =>
            fireEvent.click(screen.getAllByRole("button", { name: "Kick device" }).at(-1)!)
        );
        expect(kick).toHaveBeenCalledWith({
            routerId: router().id,
            mac: "AA:11:22:33:44:01",
            confirmSelf: false
        });
    });

    const pickLength = async () => {
        await openListed();
        const menu = await menuOf("Kitchen display");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Time out" }));
        return screen.findByRole("dialog");
    };

    it("times out for a usual length, shown at once", async () => {
        const dialog = await pickLength();
        fireEvent.click(within(dialog).getByRole("button", { name: "1 hour" }));
        await act(async () =>
            fireEvent.click(within(dialog).getByRole("button", { name: "Time out" }))
        );
        expect(timeOut).toHaveBeenCalledWith(expect.objectContaining({ minutes: 60 }));
        expect(await screen.findByText("Timed out")).toBeTruthy();
    });

    it("times out for a length of the operator's own, once it is a valid one", async () => {
        const dialog = await pickLength();
        fireEvent.click(within(dialog).getByRole("button", { name: "Other" }));
        const send = within(dialog).getByRole("button", { name: "Time out" });
        fireEvent.click(send);
        const amount = within(dialog).getByLabelText(/For how long \*/);
        fireEvent.change(amount, { target: { value: "9999" } });
        // 9999 hours is past a year: said, and not sent.
        expect(within(dialog).getByText("Use a whole number, up to a year.")).toBeTruthy();
        fireEvent.click(send);
        expect(timeOut).not.toHaveBeenCalled();
        fireEvent.change(amount, { target: { value: "3" } });
        await act(async () => fireEvent.click(send));
        expect(timeOut).toHaveBeenLastCalledWith(expect.objectContaining({ minutes: 180 }));
    });

    it("offers only the way back for a device that is timed out, until its time is up", async () => {
        const at = (ms: number) => new Date(Date.now() + ms).toISOString();
        answer = () => page([client({ timeoutUntil: at(3_600_000) })]);
        await openListed();
        expect(await screen.findByText("Timed out")).toBeTruthy();
        const menu = await menuOf("Kitchen display");
        expect(within(menu).queryByRole("menuitem", { name: "Kick device" })).toBeNull();
        await act(async () =>
            fireEvent.click(within(menu).getByRole("menuitem", { name: "End time-out" }))
        );
        expect(timeOut).toHaveBeenCalledWith(expect.objectContaining({ minutes: null }));
    });

    it("opens the sheet for details", async () => {
        await openListed();
        const menu = await menuOf("Kitchen display");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Open details" }));
        expect(await screen.findByText("Identity")).toBeTruthy();
    });

    it("asks the server for the internet side only when switched on", async () => {
        await openListed();
        expect(asked.at(-1)).toContain("internet=false");
        fireEvent.click(screen.getByRole("switch", { name: "Show internet side" }));
        await waitFor(() => expect(asked.at(-1)).toContain("internet=true"));
    });
});

describe("a device's sheet", () => {
    /** The routers kept from the test before are drawn first: wait for this one's own. */
    const listed = openListed;

    async function opened() {
        fireEvent.click(await listed());
        return screen.findByText("Device details").catch(() => screen.findByRole("dialog"));
    }

    it("opens with the MAC, the history and the connection", async () => {
        await opened();
        expect((await screen.findAllByText("AA:11:22:33:44:01")).length).toBeGreaterThan(1);
        expect(screen.getByText("First seen")).toBeTruthy();
        expect(screen.getByText("Port")).toBeTruthy();
        expect(screen.getByText(/No, the address can change/)).toBeTruthy();
    });

    it("renames a device from the sheet", async () => {
        await opened();
        const field = (await screen.findByLabelText("Name")) as HTMLInputElement;
        const save = screen.getByRole("button", { name: "Save" });
        expect(save.hasAttribute("disabled")).toBe(true);
        fireEvent.change(field, { target: { value: " Wall display " } });
        await act(async () => fireEvent.click(save));
        expect(rename).toHaveBeenCalledWith({
            routerId: router().id,
            mac: "AA:11:22:33:44:01",
            name: " Wall display "
        });
    });

    it("asks before blocking, and does not block when the answer is no", async () => {
        await opened();
        fireEvent.click(await screen.findByRole("button", { name: "Ban device" }));
        expect(await screen.findByText("Ban this device?")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(block).not.toHaveBeenCalled();
    });

    it("blocks once confirmed", async () => {
        await opened();
        fireEvent.click(await screen.findByRole("button", { name: "Ban device" }));
        await screen.findByText("Ban this device?");
        const confirmButtons = screen.getAllByRole("button", { name: "Ban device" });
        await act(async () => fireEvent.click(confirmButtons.at(-1)!));
        expect(block).toHaveBeenCalledWith({
            routerId: router().id,
            mac: "AA:11:22:33:44:01",
            blocked: true,
            confirmSelf: false
        });
    });

    it("asks before a fixed address turns port filtering back on, and only then does it", async () => {
        await opened();
        const make = async () => {
            fixed.mockResolvedValueOnce({ error: "x", code: "filteringOff" });
            fireEvent.click(await screen.findByRole("button", { name: "Make address fixed" }));
            return (await screen.findByText(/stopped filtering networks by port/)).closest(
                "[role=dialog]"
            ) as HTMLElement;
        };
        fireEvent.click(within(await make()).getByRole("button", { name: "Cancel" }));
        await screen.findByRole("button", { name: "Make address fixed" });
        expect(fixed).toHaveBeenCalledTimes(1);
        const again = await make();
        await act(async () =>
            fireEvent.click(within(again).getByRole("button", { name: "Apply" }))
        );
        expect(
            fixed.mock.calls.map(([sent]) => (sent as { allowFiltering: boolean }).allowFiltering)
        ).toEqual([false, false, true]);
    });

    it("keeps the limit button off until both speeds are whole numbers in range", async () => {
        await opened();
        const apply = await screen.findByRole("button", { name: "Apply" });
        const down = screen.getByLabelText("Download (Mbps)");
        const up = screen.getByLabelText("Upload (Mbps)");
        expect(apply.hasAttribute("disabled")).toBe(true);
        fireEvent.change(down, { target: { value: "20" } });
        expect(apply.hasAttribute("disabled")).toBe(true);
        fireEvent.change(up, { target: { value: "0" } });
        expect(apply.hasAttribute("disabled")).toBe(true);
        expect(screen.getByText("Use whole numbers from 1 to 10000.")).toBeTruthy();
        fireEvent.change(up, { target: { value: "5" } });
        expect(apply.hasAttribute("disabled")).toBe(false);
        await act(async () => fireEvent.click(apply));
        expect(limit).toHaveBeenCalledWith({
            routerId: router().id,
            mac: "AA:11:22:33:44:01",
            limit: { down: 20, up: 5 }
        });
    });

    it("keeps what is being typed when the list is read again, and starts with nothing to apply", async () => {
        let reads = 0;
        answer = () => {
            reads += 1;
            return page([client({ limit: { up: 5, down: 20 } })], {
                readAt: new Date(Date.UTC(2026, 11, 16, 12, 0, reads)).toISOString()
            });
        };
        await opened();
        const apply = await screen.findByRole("button", { name: "Apply" });
        expect(apply.hasAttribute("disabled")).toBe(true);
        const down = screen.getByLabelText("Download (Mbps)") as HTMLInputElement;
        fireEvent.change(down, { target: { value: "50" } });
        const before = reads;
        await act(async () =>
            fireEvent.click(screen.getByRole("button", { name: "Refresh", hidden: true }))
        );
        await waitFor(() => expect(reads).toBeGreaterThan(before));
        expect((screen.getByLabelText("Download (Mbps)") as HTMLInputElement).value).toBe("50");
        expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(false);
    });

    it("offers to unblock a blocked device, and to lift a cap", async () => {
        answer = () => page([client({ blocked: true, limit: { up: 5, down: 20 } })]);
        fireEvent.click(await listed());
        expect(await screen.findByRole("button", { name: "Unban device" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Remove limit" })).toBeTruthy();
        expect(screen.getByText("Now limited to 20 down and 5 up.")).toBeTruthy();
    });
});

describe("on a phone", () => {
    it("puts the filters in a sheet and leaves the page as the only scroll", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(max-width: 639px)",
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        }));
        open();
        await screen.findByText("Kitchen display");
        expect(document.querySelector(".overflow-y-auto")).toBeNull();
        expect(screen.queryByRole("button", { name: "Policies" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Filters" }));
        expect(await screen.findByRole("button", { name: "Policies" })).toBeTruthy();
    });
});

describe("picking several devices", () => {
    const MACS = ["AA:11:22:33:44:01", "AA:11:22:33:44:02", "AA:11:22:33:44:03"];
    const NAMES = ["Alpha", "Beta", "Gamma"];
    const three = () => page(MACS.map((mac, at) => client({ mac, name: NAMES[at] })));
    const box = (name: string) => screen.getByRole("button", { name: `Select ${name}` });

    async function openThree() {
        answer = three;
        open();
        await waitFor(() => expect(asked.some((url) => url.includes(router().id))).toBe(true));
        await screen.findByText("Alpha");
    }

    it("takes the run with Shift and lets go on Escape", async () => {
        await openThree();
        fireEvent.click(box("Alpha"));
        expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeTruthy();
        fireEvent.click(box("Gamma"), { shiftKey: true });
        expect(screen.getByRole("toolbar", { name: "3 selected" })).toBeTruthy();
        fireEvent.click(box("Beta"));
        expect(box("Beta").getAttribute("aria-pressed")).toBe("false");
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("toolbar")).toBeNull();
    });

    it("selects everything the filters match, loaded or not", async () => {
        all.mockResolvedValueOnce({
            items: [...MACS, "AA:11:22:33:44:09"].map((mac) => ({ mac, name: mac }))
        });
        await openThree();
        await act(async () =>
            fireEvent.click(screen.getByRole("checkbox", { name: /Select all/ }))
        );
        expect(screen.getByRole("toolbar", { name: "4 selected" })).toBeTruthy();
        expect(all).toHaveBeenCalledWith(router().id, expect.objectContaining({ online: "all" }));
    });

    it("bans them in one request after naming them, and keeps what was refused", async () => {
        bulk.mockResolvedValueOnce({
            result: {
                done: [MACS[0]],
                failed: [{ mac: MACS[1], name: "Beta", code: "clientProtected" }],
                wifiMissed: false
            }
        });
        await openThree();
        fireEvent.click(box("Alpha"));
        fireEvent.click(box("Beta"));
        fireEvent.click(screen.getByRole("button", { name: "Ban" }));
        expect(await screen.findByText("Ban 2 devices?")).toBeTruthy();
        expect(screen.getByText(/Alpha, Beta/)).toBeTruthy();
        const buttons = screen.getAllByRole("button", { name: "Ban" });
        await act(async () => fireEvent.click(buttons.at(-1)!));
        expect(bulk).toHaveBeenCalledTimes(1);
        expect(bulk).toHaveBeenCalledWith({
            routerId: router().id,
            macs: [MACS[0], MACS[1]],
            action: { type: "block", blocked: true }
        });
        expect(await screen.findByText("1 device not changed")).toBeTruthy();
        expect(screen.getByText(/Beta: This is the router/)).toBeTruthy();
        expect(screen.getAllByText("Banned")).toHaveLength(1);
    });

    it("puts the rows back when the request fails", async () => {
        bulk.mockResolvedValueOnce({ error: "Polaris could not reach it." });
        await openThree();
        fireEvent.click(box("Alpha"));
        fireEvent.click(screen.getByRole("button", { name: "Ban" }));
        await screen.findByText("Ban 1 device?");
        const buttons = screen.getAllByRole("button", { name: "Ban" });
        await act(async () => fireEvent.click(buttons.at(-1)!));
        expect(await screen.findByText("Polaris could not reach it.")).toBeTruthy();
        expect(screen.queryByText("Banned")).toBeNull();
    });
});
