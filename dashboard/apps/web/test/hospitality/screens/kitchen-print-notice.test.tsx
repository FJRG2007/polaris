// @vitest-environment jsdom
/**
 * What the waiter is told when an order they sent did not come out at a
 * station. At a station that only prints, the paper is the only way the order
 * reaches anyone, so a station with no printer is said (never dropped in
 * silence) and "Print again" is offered for once a printer is chosen; a
 * printer that is offline or refused the job is said with the same offer.
 */

import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const LINE = "0196f1d2-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({ again: vi.fn(async (_input: unknown): Promise<unknown> => ({ ok: true, printed: { bar: "printed" } })) }));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ printKitchenAction: state.again }));

const { kitchenFailures, useKitchenPrintNotice } = await import("@polaris-app/hospitality/src/screens/print-notice");
const { ToastProvider } = await import("@polaris/ui");
type KitchenPrint = Parameters<typeof kitchenFailures>[0];

afterEach(cleanup);

function Sent({ printed }: { printed: KitchenPrint }) {
    const notice = useKitchenPrintNotice();
    useEffect(() => notice(ORDER, [LINE], printed), [notice, printed]);
    return null;
}

describe("hospitality kitchen print notice", () => {
    it("counts a print-only station with no printer as not printed", () => {
        expect(kitchenFailures({ kitchen: "printed", bar: "unset" })).toEqual([{ station: "bar", outcome: "unset" }]);
        expect(kitchenFailures({ kitchen: "backup" })).toEqual([]);
    });

    it("tells the waiter a print-only station has no printer, and prints again there once asked", async () => {
        render(<ToastProvider><Sent printed={{ kitchen: "printed", bar: "unset" }} /></ToastProvider>);
        expect(await screen.findByText("print.kitchen.notPrinted:stations.bar")).toBeTruthy();
        expect(screen.getByText("print.kitchen.unset")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /print\.kitchen\.again/ }));
        await waitFor(() => expect(state.again).toHaveBeenCalledWith({ orderId: ORDER, lineIds: [LINE], stations: ["bar"] }));
    });

    it("says an offline printer with the same offer to print again", async () => {
        render(<ToastProvider><Sent printed={{ kitchen: "busy" }} /></ToastProvider>);
        expect(await screen.findByText("print.kitchen.notPrinted:stations.kitchen")).toBeTruthy();
        expect(screen.getByText("print.slip.busy")).toBeTruthy();
        expect(screen.getByRole("button", { name: /print\.kitchen\.again/ })).toBeTruthy();
    });

    it("says nothing when every station printed", async () => {
        render(<ToastProvider><Sent printed={{ kitchen: "printed" }} /></ToastProvider>);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(screen.queryByText(/print\.kitchen\.notPrinted/)).toBeNull();
    });
});
