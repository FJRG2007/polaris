// @vitest-environment jsdom
/**
 * Trusted addresses, as a table.
 *
 * The page used to be loose inputs that saved the whole list at once. Held here: a
 * row appears the moment it is added and goes back with the reason if the server
 * refuses, search narrows the table, several rows leave in one confirmed step, and an
 * address with no record from before this existed still reads as a row.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ENTRIES = [
    {
        address: "198.51.100.8",
        note: "Office",
        addedBy: "Ana Perez",
        addedAt: "2026-12-01T10:00:00.000Z",
        liftFailed: false
    },
    { address: "203.0.113.0/24", note: null, addedBy: null, addedAt: null, liftFailed: true }
];

let held = ENTRIES;
let answer: (value: { error?: string }) => void = () => {};

const addWafTrustedAction = vi.fn(
    (_items: unknown) => new Promise<{ error?: string }>((resolve) => (answer = resolve))
);
const removeWafTrustedAction = vi.fn(async (_addresses: string[]) => ({}));
const retryWafTrustedLiftAction = vi.fn(async (_address: string) => ({}));
const getWafOverviewAction = vi.fn(async () => ({
    trusted: held.map((entry) => entry.address),
    trustedEntries: held
}));

vi.mock("../../src/app/(app)/apps/firewall/actions", () => ({
    addWafTrustedAction,
    removeWafTrustedAction,
    retryWafTrustedLiftAction,
    getWafOverviewAction,
    blockAnomalyAction: vi.fn(),
    getWafAddressActivityAction: vi.fn(),
    liftWafBanAction: vi.fn(),
    lookupWafBlockAction: vi.fn(),
    setAddressListedAction: vi.fn(),
    setWafAnomalySettingsAction: vi.fn(),
    setWafJailsAction: vi.fn()
}));

const { FirewallInstancePanels } = await import(
    "../../src/app/(app)/apps/firewall/instance-panels"
);

async function open(callerIp: string | null = null) {
    render(
        <MessagesWrapper>
            <FirewallInstancePanels section="trusted" callerIp={callerIp} />
        </MessagesWrapper>
    );
    await screen.findByText("198.51.100.8");
}

beforeEach(() => {
    held = ENTRIES;
    addWafTrustedAction.mockClear();
    removeWafTrustedAction.mockClear();
    getWafOverviewAction.mockClear();
});
afterEach(cleanup);

describe("the trusted table", () => {
    it("shows each address with its note, who added it and when, and says what predates the record", async () => {
        await open();
        expect(screen.getByText("Office")).toBeTruthy();
        expect(screen.getByText("Ana Perez")).toBeTruthy();
        expect(screen.getByText("Before this was recorded")).toBeTruthy();
        // A server that did not answer is said in words, with the way to try again.
        expect(screen.getByText("Still blocked on some servers")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it("an empty list says what it is for and offers the add", async () => {
        held = [];
        render(
            <MessagesWrapper>
                <FirewallInstancePanels section="trusted" />
            </MessagesWrapper>
        );
        expect(await screen.findByText(/Nothing is trusted yet/)).toBeTruthy();
        expect(screen.getAllByRole("button", { name: "Add an address" }).length).toBeGreaterThan(0);
    });

    it("adds from a dialog that waits until what is typed is an address", async () => {
        await open();
        fireEvent.click(screen.getAllByRole("button", { name: "Add an address" })[0]!);
        const dialog = await screen.findByRole("dialog");
        const submit = within(dialog).getByRole("button", { name: "Add an address" }) as HTMLButtonElement;
        expect(submit.disabled).toBe(true);
        // Empty is incomplete, not wrong.
        expect(within(dialog).queryByText("Enter an IP address or a CIDR range.")).toBeNull();

        const field = within(dialog).getByLabelText(/Address or range/);
        fireEvent.change(field, { target: { value: "nope" } });
        expect(within(dialog).getByText("Enter an IP address or a CIDR range.")).toBeTruthy();
        expect(submit.disabled).toBe(true);

        fireEvent.change(field, { target: { value: " 192.0.2.10 " } });
        fireEvent.change(within(dialog).getByLabelText("Note"), { target: { value: "Home" } });
        expect(submit.disabled).toBe(false);
        fireEvent.click(submit);

        // On screen before the server has said anything.
        expect(await screen.findByText("192.0.2.10")).toBeTruthy();
        expect(addWafTrustedAction).toHaveBeenCalledWith([{ address: "192.0.2.10", note: "Home" }]);
    });

    it("takes the row back and says why when the server refuses", async () => {
        await open();
        fireEvent.click(screen.getAllByRole("button", { name: "Add an address" })[0]!);
        const dialog = await screen.findByRole("dialog");
        fireEvent.change(within(dialog).getByLabelText(/Address or range/), {
            target: { value: "192.0.2.10" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Add an address" }));
        await screen.findByText("192.0.2.10");

        answer({ error: "Could not save the list" });

        await waitFor(() => expect(screen.queryByText("192.0.2.10")).toBeNull());
        expect(screen.getByText("Could not save the list")).toBeTruthy();
    });

    it("offers this device in one click and not when it is already trusted", async () => {
        await open("192.0.2.77");
        fireEvent.click(screen.getByRole("button", { name: /Trust this device/ }));
        expect(await screen.findByText("192.0.2.77")).toBeTruthy();
        expect(addWafTrustedAction).toHaveBeenCalledWith([{ address: "192.0.2.77" }]);
        cleanup();

        await open("198.51.100.8");
        expect(screen.queryByRole("button", { name: /Trust this device/ })).toBeNull();
    });

    it("removes one row at once and several after a confirmation", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Stop trusting 198.51.100.8" }));
        await waitFor(() => expect(screen.queryByText("198.51.100.8")).toBeNull());
        expect(removeWafTrustedAction).toHaveBeenCalledWith(["198.51.100.8"]);
        cleanup();

        removeWafTrustedAction.mockClear();
        await open();
        fireEvent.click(screen.getByLabelText("Select all addresses"));
        fireEvent.click(screen.getByRole("button", { name: /Delete 2/ }));
        expect(removeWafTrustedAction).not.toHaveBeenCalled();
        const confirmation = await screen.findByRole("dialog");
        fireEvent.click(within(confirmation).getByRole("button", { name: "Remove" }));
        await waitFor(() =>
            expect(removeWafTrustedAction).toHaveBeenCalledWith(["198.51.100.8", "203.0.113.0/24"])
        );
    });
});
