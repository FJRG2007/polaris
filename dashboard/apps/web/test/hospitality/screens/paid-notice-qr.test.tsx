// @vitest-environment jsdom
/**
 * A dine-in check just paid: the "Paid" notice offers the receipt QR for the
 * customer still at the table, even at a venue that prints every receipt (where
 * the notice used to be the plain printed line). The dialog it opens lives on
 * the service screen, so it survives the order panel closing after the payment.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string) => key
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ printKitchenAction: vi.fn() }));

const { usePaidNotice } = await import("@polaris-app/hospitality/src/screens/print-notice");
const { ToastProvider } = await import("@polaris/ui");

afterEach(cleanup);

function Paid({ qr }: { qr?: () => void }) {
    const notice = usePaidNotice();
    useEffect(() => notice("Paid", "printed", { receipt: "always" }, async () => ({ ok: true, printed: "printed" }), undefined, qr), [notice, qr]);
    return null;
}

describe("hospitality paid notice receipt QR", () => {
    it("offers the receipt QR on a venue that prints every receipt, and opens it once tapped", async () => {
        const qr = vi.fn();
        render(<ToastProvider><Paid qr={qr} /></ToastProvider>);
        const button = await screen.findByRole("button", { name: /receipt\.qr/ });
        expect(screen.getByText("print.order.receiptPrinted")).toBeTruthy();
        fireEvent.click(button);
        await waitFor(() => expect(qr).toHaveBeenCalledTimes(1));
    });

    it("offers no QR when the check is not settled at the table", async () => {
        render(<ToastProvider><Paid /></ToastProvider>);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(screen.queryByRole("button", { name: /receipt\.qr/ })).toBeNull();
    });

    it("keeps the QR and invoice dialogs on the service screen, not in the order panel that closes on pay", () => {
        const source = readFileSync(join(process.cwd(), "../hospitality/src/screens/service-screen.tsx"), "utf8");
        const panel = source.slice(source.indexOf("function OrderPanel("));
        expect(panel.length).toBeLessThan(source.length);
        expect(source.slice(0, source.indexOf("function OrderPanel("))).toMatch(/\{receiptQrs\.dialog\}/);
        expect(panel).not.toMatch(/useInvoiceOffer\(\)|useReceiptQrOffer\(\)/);
    });
});
