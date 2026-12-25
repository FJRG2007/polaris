// @vitest-environment jsdom

/**
 * A network's "who can connect" section, rendered: the rule editor (only approved
 * devices, only some kinds) and the queue of devices waiting for a decision. The
 * server is a fake action; the router is never reached.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

let routerNumber = 0;
const routerId = () => `0b6f1c0e-5a3d-4c1e-9d7a-${String(routerNumber).padStart(12, "0")}`;

const row = (mac: string, extra: Record<string, unknown> = {}) => ({
    mac,
    name: `Device ${mac.slice(-2)}`,
    vendor: null,
    ip: "10.99.20.30",
    kind: "phone",
    os: null,
    model: null,
    basis: "name",
    online: true,
    lastSeen: "2026-12-20T10:00:00.000Z",
    behind: 0,
    randomMac: false,
    ...extra
});

const view = (extra: Record<string, unknown> = {}) => ({
    kinds: null,
    strict: true,
    waiting: [row("AA:11:22:33:44:01"), row("AA:11:22:33:44:02", { behind: 3, kind: "network" })],
    refusedKind: [],
    denied: [],
    approved: [row("AA:11:22:33:44:09", { kind: "computer" })],
    counts: { waiting: 2, refusedKind: 0, denied: 0, approved: 1, allowed: 1 },
    limited: false,
    ...extra
});

const read = vi.fn();
const decide = vi.fn();
const save = vi.fn();
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/access-actions"))
}));
vi.mock("@/app/(app)/router/access-actions", () => ({
    readNetworkAccessAction: (input: unknown) => read(input),
    decideAction: (input: unknown) => decide(input),
    saveRuleAction: (input: unknown) => save(input),
    exportApprovedAction: vi.fn(async () => ({ csv: "mac" }))
}));
// The mark of a device is drawn elsewhere; here only what the list says about it matters.
vi.mock("@/app/(app)/router/clients/device-icon", () => ({
    DeviceIcon: ({ title }: { title: string }) => <span role="img" aria-label={title} />,
    deviceKindText: (_t: unknown, client: { device: { kind: string } }) => client.device.kind
}));

const { NetworkAccess } = await import("@/app/(app)/router/networks/access/network-access");

function show() {
    return render(
        <MessagesWrapper>
            <NetworkAccess routerId={routerId()} networkId="guest1" />
        </MessagesWrapper>
    );
}

beforeEach(() => {
    routerNumber += 1;
    read.mockReset().mockResolvedValue(view());
    decide.mockReset().mockResolvedValue({ outcome: "applied" });
    save.mockReset().mockResolvedValue({ outcome: "applied" });
});
afterEach(cleanup);

describe("the queue", () => {
    it("lists who is waiting, with the guess marked as a guess and a repeater named as one", async () => {
        show();
        expect(await screen.findByText("Device 01")).toBeTruthy();
        expect(screen.getAllByRole("img", { name: /Probably/ }).length).toBeGreaterThan(0);
        expect(screen.getByText(/Behind a repeater \(3\)/)).toBeTruthy();
    });

    it("approves with one press, shows it at once, and sends exactly that device", async () => {
        show();
        const item = (await screen.findByText("Device 01")).closest("li")!;
        fireEvent.click(within(item).getByRole("button", { name: "Approve" }));
        await waitFor(() => expect(screen.queryByText("Device 01")).toBeNull());
        expect(decide).toHaveBeenCalledWith({
            routerId: routerId(),
            networkId: "guest1",
            macs: ["AA:11:22:33:44:01"],
            decision: "approve"
        });
    });

    it("puts the device back and says why when the router refuses", async () => {
        decide.mockResolvedValue({ error: "The router is not answering." });
        show();
        const item = (await screen.findByText("Device 01")).closest("li")!;
        fireEvent.click(within(item).getByRole("button", { name: "Refuse" }));
        expect(await screen.findByText("The router is not answering.")).toBeTruthy();
        expect(screen.getByText("Device 01")).toBeTruthy();
    });

    it("decides several at once from the checkboxes", async () => {
        show();
        await screen.findByText("Device 01");
        fireEvent.click(screen.getByRole("checkbox", { name: "Select Device 01" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Select Device 02" }));
        const bar = screen.getByRole("toolbar");
        expect(within(bar).getByText("2 devices selected")).toBeTruthy();
        fireEvent.click(within(bar).getByRole("button", { name: "Refuse" }));
        await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
        expect(decide.mock.calls[0]![0]).toMatchObject({
            macs: ["AA:11:22:33:44:01", "AA:11:22:33:44:02"],
            decision: "deny"
        });
    });

    it("says nobody is waiting when the queue is empty", async () => {
        read.mockResolvedValue(
            view({ waiting: [], counts: { waiting: 0, refusedKind: 0, denied: 0, approved: 1, allowed: 1 } })
        );
        show();
        expect(await screen.findByText("Nobody is waiting.")).toBeTruthy();
    });
});

describe("the rule editor", () => {
    it("saves only what changed: nothing to save until something is", async () => {
        read.mockResolvedValue(view({ strict: false }));
        show();
        const save1 = await screen.findByRole("button", { name: "Save" });
        expect((save1 as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole("switch", { name: "Only approved devices" }));
        // Turning it on offers to approve who is connected now, on by default.
        expect((screen.getByRole("checkbox", { name: /Approve every device connected now/ }) as HTMLInputElement).checked).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toMatchObject({
            networkId: "guest1",
            strict: true,
            kinds: null,
            approveCurrent: true,
            confirmSelf: false
        });
    });

    it("limits by kind, says it is a guess, and does not save a rule with no kind", async () => {
        read.mockResolvedValue(view({ strict: false }));
        show();
        await screen.findByRole("button", { name: "Save" });
        fireEvent.click(screen.getByRole("switch", { name: "Only some kinds of device" }));
        expect(screen.getByText(/The kind is a guess/)).toBeTruthy();
        fireEvent.click(screen.getByRole("checkbox", { name: "Computer" }));
        expect(screen.getByText("Pick at least one kind.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(save).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("checkbox", { name: "Computer" }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toMatchObject({ kinds: ["computer"], strict: false });
    });

    it("asks before leaving out the device the operator is using, then applies it", async () => {
        read.mockResolvedValue(view({ strict: false }));
        save.mockResolvedValueOnce({ error: "x", code: "clientSelf" }).mockResolvedValue({ outcome: "applied" });
        show();
        await screen.findByRole("button", { name: "Save" });
        fireEvent.click(screen.getByRole("switch", { name: "Only some kinds of device" }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        fireEvent.click(await screen.findByRole("button", { name: "Apply anyway" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
        expect(save.mock.calls[1]![0]).toMatchObject({ confirmSelf: true });
    });
});
