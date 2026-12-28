// @vitest-environment jsdom

/**
 * The router's DNS page as a person uses it: upstream servers are rows with their
 * own problem, a preset fills them, lengths read as "1 week", Save sends the
 * normalized settings, and the names the router answers are a table whose name
 * opens its edit.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ID = "7b1f2c1e-3b0a-4f3e-9d0b-0a1b2c3d4e5f";

const view = {
    settings: {
        servers: ["1.1.1.1"],
        dynamicServers: ["192.0.2.1"],
        allowRemote: true,
        cacheKiB: 2048,
        cacheUsedKiB: 100,
        cacheMaxTtl: 604_800,
        doh: { provider: "off" },
        verifyDoh: true
    },
    authorities: true,
    force: { networks: [] },
    entries: [
        {
            id: "*1",
            name: "printer.example.test",
            type: "A",
            value: "192.0.2.50",
            ttl: 86_400,
            disabled: false,
            comment: "",
            editable: true
        }
    ]
};

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/ip-actions"))
}));
vi.mock("@/app/(app)/router/equipment/ip-actions", () => ({
    readDnsAction: vi.fn(async () => ({ view })),
    saveDnsSettingsAction: vi.fn(async () => ({})),
    saveStaticEntryAction: vi.fn(async () => ({})),
    removeStaticEntryAction: vi.fn(async () => ({})),
    forceDnsAction: vi.fn(async () => ({})),
    flushDnsCacheAction: vi.fn(async () => ({})),
    installAuthoritiesAction: vi.fn(async () => ({})),
    readDnsCacheAction: vi.fn(async () => ({ cache: { rows: [], total: 0, matching: 0 } }))
}));

const { DnsPanel } = await import("@/app/(app)/router/equipment/dns-panel");
const actions = await import("@/app/(app)/router/equipment/ip-actions");

afterEach(() => {
    cleanup();
    view.settings.cacheMaxTtl = 604_800;
    vi.clearAllMocks();
});

function show() {
    render(<DnsPanel routerId={ID} />, { wrapper: MessagesWrapper });
}

describe("DnsPanel", () => {
    it("lists each upstream server in its own box and keeps Save held until something changes", async () => {
        show();
        expect(await screen.findByDisplayValue("1.1.1.1")).toBeTruthy();
        expect(screen.queryByRole("textbox", { name: "Upstream servers" })).toBeNull();
        const save = screen.getByRole("button", { name: "Save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
    });

    it("says what is wrong with a row and refuses to save it", async () => {
        show();
        fireEvent.click(await screen.findByRole("button", { name: "Add a server" }));
        const second = screen.getByRole("textbox", { name: "Server 2" });
        fireEvent.change(second, { target: { value: "not-an-address" } });
        expect(await screen.findByText("Use an IPv4 or IPv6 address.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
        fireEvent.change(second, { target: { value: "1.1.1.1" } });
        expect(await screen.findByText("This address is already in the list.")).toBeTruthy();
    });

    it("fills the rows from a preset and saves them with human lengths intact", async () => {
        show();
        const group = await screen.findByRole("group", { name: "Use" });
        fireEvent.click(within(group).getByRole("button", { name: "Quad9" }));
        expect(screen.getByDisplayValue("9.9.9.9")).toBeTruthy();
        // One week is a name, not 604800.
        expect(screen.getAllByText("1 week").length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(actions.saveDnsSettingsAction).toHaveBeenCalledTimes(1));
        const sent = vi.mocked(actions.saveDnsSettingsAction).mock.calls[0]![0] as {
            servers: string[];
            cacheMaxTtl: number;
        };
        expect(sent.servers).toEqual(["9.9.9.9", "149.112.112.112"]);
        expect(sent.cacheMaxTtl).toBe(604_800);
    });

    it("opens on the exact seconds when no name covers the length, and rejects what the router cannot keep", async () => {
        view.settings.cacheMaxTtl = 90;
        show();
        const seconds = await screen.findByRole("textbox", { name: "seconds" });
        expect((seconds as HTMLInputElement).value).toBe("90");
        expect(screen.getByText("= 90 seconds")).toBeTruthy();
        fireEvent.change(seconds, { target: { value: "700000" } });
        expect(await screen.findByText(/Use a number of seconds from 1 to 604800/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
    });

    it("shows the names it answers as a table and opens one to edit from its name", async () => {
        show();
        const name = await screen.findByRole("button", { name: "printer.example.test" });
        expect(screen.getByRole("columnheader", { name: "Answer" })).toBeTruthy();
        expect(screen.getByText("192.0.2.50")).toBeTruthy();
        fireEvent.click(name);
        expect(await screen.findByRole("dialog")).toBeTruthy();
        expect(screen.getByDisplayValue("printer.example.test")).toBeTruthy();
    });

    it("locks forcing the filter on a router too old to watch it, and says why", async () => {
        const held = view.force;
        const network = {
            id: "main",
            name: "Main",
            cidr: "192.0.2.0/24",
            gateway: "192.0.2.1",
            forced: false,
            filtered: false
        };
        view.force = { networks: [network], filterReady: true, filterSupported: false } as never;
        show();
        expect(await screen.findByText(/Update RouterOS to 7\.16 or later/)).toBeTruthy();
        const toggle = screen.getByRole("switch", { name: /Force the Polaris filter/ });
        expect((toggle as HTMLButtonElement).disabled).toBe(true);
        view.force = held;
    });
});

describe("removing a static name", () => {
    async function askToRemove() {
        show();
        await screen.findByText("printer.example.test");
        fireEvent.click(screen.getByRole("button", { name: /remove.*printer/i }));
        const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
        fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    }

    it("leaves the table before the router answers", async () => {
        vi.mocked(actions.removeStaticEntryAction).mockReturnValueOnce(new Promise(() => {}));
        await askToRemove();
        await waitFor(() => expect(screen.queryByText("printer.example.test")).toBeNull());
    });

    it("comes back when the router refuses", async () => {
        vi.mocked(actions.removeStaticEntryAction).mockResolvedValueOnce({ error: "Refused" });
        await askToRemove();
        await waitFor(() => expect(actions.removeStaticEntryAction).toHaveBeenCalled());
        expect(await screen.findByText("printer.example.test")).toBeTruthy();
    });
});
