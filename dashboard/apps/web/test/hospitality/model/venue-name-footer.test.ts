/**
 * BUG-0200 and BUG-0201: the venue's name and its ticket footer, as the save
 * validates them. The name is required and trimmed; the footer is stored the
 * way the ticket prints it (each line trimmed, blank lines dropped) and refused
 * past the six lines and 240 characters a ticket holds, instead of being cut
 * silently at print time.
 */

import { describe, expect, it } from "vitest";
import { FOOTER_LINES, FOOTER_MAX, footerFits, normalFooter, venueInput } from "@polaris-app/hospitality/src/model/schemas";

const VENUE = { id: null, name: "Bar Sol", currency: "EUR", ticketPrefix: "T" };

describe("venue name (BUG-0200)", () => {
    it("is trimmed and required", () => {
        expect(venueInput.parse({ ...VENUE, name: "  Bar Sol de Triana " }).name).toBe("Bar Sol de Triana");
        expect(venueInput.safeParse({ ...VENUE, name: "   " }).success).toBe(false);
        expect(venueInput.safeParse({ ...VENUE, name: "x".repeat(81) }).success).toBe(false);
    });
});

describe("ticket footer (BUG-0201)", () => {
    it("is stored as it prints: lines trimmed, blank ones dropped, Windows line ends read", () => {
        expect(normalFooter("  Gracias por su visita  \r\n\r\n  IVA incluido \n")).toBe("Gracias por su visita\nIVA incluido");
        expect(venueInput.parse({ ...VENUE, footer: " Gracias \n\n Vuelva pronto " }).footer).toBe("Gracias\nVuelva pronto");
        expect(venueInput.parse(VENUE).footer).toBe("");
    });

    it("refuses more than the ticket holds", () => {
        const seven = Array.from({ length: FOOTER_LINES + 1 }, (_, i) => `Line ${i + 1}`).join("\n");
        expect(footerFits(normalFooter(seven))).toBe(false);
        expect(venueInput.safeParse({ ...VENUE, footer: seven }).success).toBe(false);
        expect(venueInput.safeParse({ ...VENUE, footer: "x".repeat(FOOTER_MAX + 1) }).success).toBe(false);
        expect(venueInput.safeParse({ ...VENUE, footer: "x".repeat(FOOTER_MAX) }).success).toBe(true);
    });
});
