// @vitest-environment jsdom
/**
 * Issuing codes: one code is the usual case and needs no count; several at once
 * is asked for, and only then is the count shown and sent.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const calls = vi.hoisted(() => ({ issue: vi.fn() }));

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/app/(app)/router/equipment/portal-actions", () => ({
    issueVouchersAction: calls.issue,
    issueSlotVouchersAction: vi.fn(),
    slotSourcesAction: async () => ({ sources: [] })
}));

const { VoucherIssueForm: VoucherIssue } = await import("@/app/(app)/router/equipment/voucher-issue");

afterEach(() => {
    cleanup();
    calls.issue.mockReset();
});

const draw = () =>
    render(<VoucherIssue routerId="00000000-0000-4000-8000-000000000000" networkId="guest1" onIssued={() => undefined} onCancel={() => undefined} />);

describe("issuing codes", () => {
    it("makes one code by default, with no count to fill in", async () => {
        calls.issue.mockResolvedValue({ vouchers: [] });
        draw();
        expect(screen.queryByLabelText(/portal\.count/)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "portal.issueOne" }));
        await waitFor(() => expect(calls.issue).toHaveBeenCalledTimes(1));
        expect(calls.issue.mock.calls[0]![0]).toMatchObject({ count: 1 });
    });

    it("asks for the count only once several are wanted, and sends it", async () => {
        calls.issue.mockResolvedValue({ vouchers: [] });
        draw();
        fireEvent.click(screen.getByRole("switch", { name: "portal.several" }));
        const count = screen.getByLabelText(/portal\.count/);
        fireEvent.change(count, { target: { value: "25" } });
        fireEvent.click(screen.getByRole("button", { name: "portal.issue" }));
        await waitFor(() => expect(calls.issue).toHaveBeenCalledTimes(1));
        expect(calls.issue.mock.calls[0]![0]).toMatchObject({ count: 25 });
    });
});
