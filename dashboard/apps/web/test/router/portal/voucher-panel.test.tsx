// @vitest-environment jsdom
/**
 * The table of codes as staff use it: rows read after the first paint, chosen and
 * revoked together (drawn at once, put back when refused), and the issue form
 * behind its button.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const calls = vi.hoisted(() => ({ list: vi.fn(), bulk: vi.fn() }));

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/display-format", () => ({
    useDisplayFormat: () => ({ dateTime: (value: string) => value })
}));
vi.mock("@/app/(app)/router/equipment/portal-actions", () => ({
    listVouchersAction: calls.list,
    bulkVouchersAction: calls.bulk,
    slotSourcesAction: async () => ({ sources: [] })
}));

const { VoucherPanel } = await import("@/app/(app)/router/equipment/voucher-panel");

const row = (n: number) => ({
    id: `id${n}`,
    code: `ABCDEFGHJ${n}`,
    label: "",
    limitMinutes: null,
    limitMegabytes: null,
    devices: 1,
    status: "unused",
    startsAt: null,
    expiresAt: "2030-01-20T00:00:00.000Z",
    createdAt: "2030-01-10T00:00:00.000Z",
    assignedName: "",
    assignedContact: "",
    usedSeconds: null,
    usedBytes: null,
    online: 0
});

beforeEach(() => {
    // jsdom lays nothing out: give the table's scrolling box a height to window against.
    for (const side of ["clientWidth", "clientHeight", "offsetWidth", "offsetHeight"])
        Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 800 });
    calls.list.mockResolvedValue({ items: [row(2), row(3)], next: null });
    calls.bulk.mockReset();
});
afterEach(cleanup);

async function open() {
    render(<VoucherPanel routerId="r" networkId="n" networkName="Guests" />);
    await screen.findByText("ABCDE-FGHJ2");
}

async function revokeAll() {
    fireEvent.click(screen.getByRole("checkbox", { name: "portal.selectAll" }));
    fireEvent.click(screen.getAllByRole("button", { name: "portal.revoke" })[0]!);
    const dialog = await screen.findByRole("dialog");
    const confirm = [...dialog.querySelectorAll("button")].find(
        (one) => one.textContent === "portal.revoke"
    );
    fireEvent.click(confirm!);
}

describe("the table of codes", () => {
    it("shows the list, with the issue form only behind its button", async () => {
        await open();
        expect(screen.queryByLabelText("portal.validFor")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "portal.issue" }));
        expect(screen.getByLabelText("portal.assignedTo")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "portal.back" }));
        expect(await screen.findByText("ABCDE-FGHJ2")).toBeTruthy();
    });

    it("revokes the chosen rows at once and keeps them on a refusal", async () => {
        await open();
        let answer: (value: { error: string }) => void = () => undefined;
        calls.bulk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        await revokeAll();
        await waitFor(() => expect(screen.getAllByText("portal.status.revoked")).toHaveLength(2));
        expect(calls.bulk).toHaveBeenCalledWith({
            op: "revoke",
            r: "r",
            n: "n",
            ids: ["id2", "id3"]
        });
        answer({ error: "refused" });
        expect(await screen.findByText("refused")).toBeTruthy();
        expect(screen.queryByText("portal.status.revoked")).toBeNull();
    });
});
