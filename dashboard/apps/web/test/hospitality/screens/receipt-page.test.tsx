/**
 * The public receipt page a printed QR opens: the paper's lines for a good
 * token, one plain sentence for a token that opens nothing, and a pause for an
 * address that asks too often - checked before the token is even looked at.
 * A takeaway's receipt leads with its number and whether it is ready, and
 * offers the phone alert only while there is something left to tell. Under
 * the receipt: the full invoice already issued, or the request form while the
 * venue still takes requests, and nothing once it does not.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    allowed: true,
    /** A dashboard older than host API 1.4, which has no webPush. */
    oldHost: false,
    rateLimit: vi.fn(),
    readReceiptLayout: vi.fn(),
    pickupStatus: vi.fn(async () => null as null | Record<string, unknown>),
    vapidPublicKey: vi.fn(async () => "BKey"),
    invoiceOffer: vi.fn(async () => null as null | Record<string, unknown>),
    receiptLoyalty: vi.fn(async () => null as null | Record<string, unknown>)
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        requestContext: { clientIp: vi.fn(async () => "203.0.113.7") },
        i18nRequest: { getLocale: vi.fn(async () => "en-US") },
        rateLimitService: { rateLimit: state.rateLimit },
        get webPush() {
            return state.oldHost ? undefined : { vapidPublicKey: state.vapidPublicKey };
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/pickup-push", () => ({ pickupStatus: state.pickupStatus }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ readReceiptLayout: state.readReceiptLayout }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ invoiceOffer: state.invoiceOffer }));
vi.mock("@polaris-app/hospitality/src/lib/loyalty", () => ({ receiptLoyalty: state.receiptLoyalty }));

const { ReceiptPage } = await import("@polaris-app/hospitality/src/screens/receipt-page");

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";

async function page(token = TOKEN): Promise<string> {
    return renderToStaticMarkup(await ReceiptPage({ token }));
}

beforeEach(() => {
    state.allowed = true;
    state.oldHost = false;
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async () => ({ ok: state.allowed }));
    state.readReceiptLayout.mockReset();
    state.pickupStatus.mockReset();
    state.pickupStatus.mockResolvedValue(null);
    state.vapidPublicKey.mockClear();
    state.invoiceOffer.mockReset();
    state.invoiceOffer.mockResolvedValue(null);
    state.receiptLoyalty.mockReset();
    state.receiptLoyalty.mockResolvedValue(null);
});

describe("public receipt page", () => {
    it("still shows a takeaway's state on a dashboard with no webPush, without the alert key", async () => {
        state.oldHost = true;
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.pickupStatus.mockResolvedValue({ no: 12, state: "preparing", readyAt: null });
        const html = await page();
        expect(html).toContain('data-pickup-state="preparing"');
        expect(html).toContain("Bar SL");
        expect(state.vapidPublicKey).not.toHaveBeenCalled();
    });

    it("draws the receipt's lines and a print button", async () => {
        state.readReceiptLayout.mockResolvedValue([
            { type: "text", text: "Bar SL", align: "center", bold: true },
            { type: "rule" },
            { type: "row", left: "2 x Paella", right: "30,00 €" },
            { type: "row", left: "TOTAL", right: "30,00 €", bold: true, size: "large" }
        ]);
        const html = await page();
        expect(html).toContain("Bar SL");
        expect(html).toContain("2 x Paella");
        expect(html).toContain("receipt.print");
        expect(state.readReceiptLayout).toHaveBeenCalledWith(TOKEN);
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.receipt:203.0.113.7", expect.any(Number), 60_000);
    });

    it("shows a table's receipt with no pickup number and asks for no push key", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        const html = await page();
        expect(html).not.toContain("data-pickup-state");
        expect(state.vapidPublicKey).not.toHaveBeenCalled();
    });

    it("leads a takeaway's receipt with its number, still being prepared, and the alert button", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.pickupStatus.mockResolvedValue({ no: 12, state: "preparing", readyAt: null });
        const html = await page();
        expect(html).toContain('data-pickup-state="preparing"');
        expect(html).toContain("#12");
        expect(html).toContain("guestPickup.preparing");
        expect(html.indexOf("data-pickup-state")).toBeLessThan(html.indexOf("Bar SL"));
        expect(state.vapidPublicKey).toHaveBeenCalledTimes(1);
    });

    it("needs no push key once the order was collected", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.pickupStatus.mockResolvedValue({ no: 12, state: "collected", readyAt: "2026-11-29T20:00:00.000Z" });
        const html = await page();
        expect(html).toContain("guestPickup.collected");
        expect(state.vapidPublicKey).not.toHaveBeenCalled();
    });

    it("says the link opens nothing for an unknown token, and shows no receipt", async () => {
        state.readReceiptLayout.mockResolvedValue(null);
        const html = await page();
        expect(html).toContain("receipt.goneTitle");
        expect(html).not.toContain("receipt.print");
    });

    it("asks to wait, without reading any receipt, when the address asked too often", async () => {
        state.allowed = false;
        const html = await page();
        expect(html).toContain("receipt.slowTitle");
        expect(state.readReceiptLayout).not.toHaveBeenCalled();
    });

    it("says the customer's points when the check had one, with a link to their card", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.receiptLoyalty.mockResolvedValue({ unit: "points", balance: 125, target: 9, cardToken: "c".repeat(32) });
        const html = await page();
        expect(html).toContain('data-testid="receipt-loyalty"');
        expect(html).toContain("loyalty.yourPoints");
        expect(html).toContain(`/hospitality-link/c/${"c".repeat(32)}`);
        expect(state.receiptLoyalty).toHaveBeenCalledWith(TOKEN);
    });

    it("says nothing about a card when the check had no customer", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        const html = await page();
        expect(html).not.toContain("receipt-loyalty");
    });

    it("escapes what the receipt says instead of drawing it as markup", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "<script>alert(1)</script>" }]);
        const html = await page();
        expect(html).not.toContain("<script>");
        expect(html).toContain("&lt;script&gt;");
    });

    it("offers the invoice request while the venue takes requests, with its last day", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.invoiceOffer.mockResolvedValue({ token: null, number: null, open: true, until: "2026-12-31" });
        const html = await page();
        expect(html).toContain("invoice.request.title");
        expect(html).toContain("invoice.request.open");
        expect(state.invoiceOffer).toHaveBeenCalledWith(TOKEN);
    });

    it("links to the invoice already issued instead of offering a second", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.invoiceOffer.mockResolvedValue({ token: "T".repeat(32), number: "F2026-000001", open: false, until: null });
        const html = await page();
        expect(html).toContain(`/hospitality-link/f/${"T".repeat(32)}`);
        expect(html).not.toContain("invoice.request.open");
    });

    it("offers nothing once the window closed", async () => {
        state.readReceiptLayout.mockResolvedValue([{ type: "text", text: "Bar SL" }]);
        state.invoiceOffer.mockResolvedValue({ token: null, number: null, open: false, until: null });
        const html = await page();
        expect(html).not.toContain("invoice.request");
    });
});
