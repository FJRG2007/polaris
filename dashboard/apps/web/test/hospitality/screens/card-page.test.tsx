/**
 * The public loyalty card a customer opens from their receipt: their code
 * (and its QR) with the balance for a good token, one plain sentence for a
 * token that opens nothing (an erased customer), and a pause for an address
 * that asks too often - checked before the token is looked at.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    allowed: true,
    rateLimit: vi.fn(),
    readCard: vi.fn(async () => null as null | Record<string, unknown>)
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        requestContext: { clientIp: vi.fn(async () => "203.0.113.7") },
        rateLimitService: { rateLimit: state.rateLimit }
    }
}));
vi.mock("@polaris/app-host/client", () => ({ hostUi: { qrCode: { QRCodeSVG: ({ value }: { value: string }) => <svg data-qr={value} /> } } }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join("/")}` : key) }));
vi.mock("@polaris-app/hospitality/src/lib/customers", () => ({ readCard: state.readCard }));

const { CardPage } = await import("@polaris-app/hospitality/src/screens/card-page");

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";

async function page(): Promise<string> {
    return renderToStaticMarkup(await CardPage({ token: TOKEN }));
}

beforeEach(() => {
    state.allowed = true;
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async () => ({ ok: state.allowed }));
    state.readCard.mockReset();
    state.readCard.mockResolvedValue(null);
});

describe("public loyalty card", () => {
    it("shows the code as text and QR, with the stamps so far", async () => {
        state.readCard.mockResolvedValue({ name: "Ana", code: "ABCD2345", unit: "stamps", balance: 4, target: 9 });
        const html = await page();
        expect(html).toContain("ABCD2345");
        expect(html).toContain('data-qr="ABCD2345"');
        expect(html).toContain("loyalty.yourStamps 4/9");
        expect(html).toContain("card.print");
        expect(state.readCard).toHaveBeenCalledWith(TOKEN);
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.card:203.0.113.7", expect.any(Number), 60_000);
    });

    it("shows no balance while the program is off", async () => {
        state.readCard.mockResolvedValue({ name: "Ana", code: "ABCD2345", unit: null, balance: 0, target: 9 });
        expect(await page()).not.toContain("card-balance");
    });

    it("opens nothing for an erased or unknown card, and nothing at all when asked too often", async () => {
        expect(await page()).toContain("card.goneTitle");
        state.allowed = false;
        expect(await page()).toContain("receipt.slowTitle");
        expect(state.readCard).toHaveBeenCalledTimes(1);
    });
});
