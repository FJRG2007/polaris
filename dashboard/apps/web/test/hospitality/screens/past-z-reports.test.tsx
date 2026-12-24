// @vitest-environment jsdom
/**
 * The till's X print and past Z reports: the X button prints and says so, or
 * says why not; the past Zs list newest first with what each was short or over,
 * print again one by one, and page back with "Show older".
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const calls = vi.hoisted(() => ({
    printX: vi.fn(async (_input: unknown) => ({ ok: true, printed: "printed" }) as Record<string, unknown>),
    reprint: vi.fn(async (_input: unknown) => ({ ok: true, printed: "printed" }) as Record<string, unknown>),
    read: vi.fn()
}));

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({ useHospitalityFormat: () => ({ dateTime: (at: string) => at.slice(0, 10) }) }));
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({ printXAction: calls.printX, reprintZAction: calls.reprint, readClosedShiftsAction: calls.read }));

const { PastZReports, PrintXButton } = await import("@polaris-app/hospitality/src/screens/past-z-reports");
const { ToastProvider } = await import("@polaris/ui");

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const shift = (n: number, counted = 10_000, expected = 10_000) => ({ shiftId: `s${n}`, zNumber: n, openedAt: "2026-11-29T09:00:00Z", closedAt: "2026-11-29T23:00:00Z", closedByName: "Lola", counted, expected });
const money = (cents: number) => (cents / 100).toFixed(2);

beforeEach(() => {
    for (const f of Object.values(calls)) f.mockReset();
    calls.printX.mockResolvedValue({ ok: true, printed: "printed" });
    calls.reprint.mockResolvedValue({ ok: true, printed: "printed" });
});
afterEach(cleanup);

describe("the X print button", () => {
    it("prints the X and says it printed", async () => {
        render(<ToastProvider><PrintXButton venueId={VENUE} /></ToastProvider>);
        await userEvent.setup().click(screen.getByRole("button", { name: "till.printX" }));
        expect(calls.printX).toHaveBeenCalledWith({ venueId: VENUE });
        expect(await screen.findByText("till.xPrinted")).toBeTruthy();
    });

    it("says why the paper did not come out", async () => {
        calls.printX.mockResolvedValue({ ok: true, printed: "noPrinter" });
        render(<ToastProvider><PrintXButton venueId={VENUE} /></ToastProvider>);
        await userEvent.setup().click(screen.getByRole("button", { name: "till.printX" }));
        expect(await screen.findByText("till.xNotPrinted")).toBeTruthy();
        expect(screen.getByText("print.slip.noPrinter")).toBeTruthy();
    });
});

describe("the past Z reports", () => {
    it("lists them, prints one again and pages back to older ones", async () => {
        calls.read.mockResolvedValueOnce({ ok: true, shifts: [shift(12, 9_950, 10_000), shift(11)], more: true }).mockResolvedValueOnce({ ok: true, shifts: [shift(10)], more: false });
        const user = userEvent.setup();
        render(<ToastProvider><PastZReports venueId={VENUE} money={money} /></ToastProvider>);
        expect(await screen.findByText('till.zTitle {"number":12}')).toBeTruthy();
        expect(screen.getByText("till.short 0.50")).toBeTruthy();
        expect(calls.read).toHaveBeenCalledWith({ venueId: VENUE, before: undefined });

        const row = screen.getByText('till.zTitle {"number":11}').closest("div")!;
        await user.click(within(row).getByRole("button", { name: "till.zPrintAgain" }));
        expect(calls.reprint).toHaveBeenCalledWith({ shiftId: "s11" });
        expect(await screen.findByText("till.zPrinted")).toBeTruthy();

        await user.click(screen.getByRole("button", { name: "till.pastZOlder" }));
        expect(await screen.findByText('till.zTitle {"number":10}')).toBeTruthy();
        expect(calls.read).toHaveBeenLastCalledWith({ venueId: VENUE, before: 11 });
        expect(screen.queryByRole("button", { name: "till.pastZOlder" })).toBeNull();
    });

    it("says when no shift has been closed yet", async () => {
        calls.read.mockResolvedValue({ ok: true, shifts: [], more: false });
        render(<ToastProvider><PastZReports venueId={VENUE} money={money} /></ToastProvider>);
        expect(await screen.findByText("till.pastZEmpty")).toBeTruthy();
    });
});
