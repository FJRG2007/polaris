// @vitest-environment jsdom
/**
 * The invoice screens. The guest's request form says what is wrong before
 * anything is sent, sends the receipt's token with the details, opens the
 * invoice's page when it is issued and shows the server's sentence when it is
 * not. The A4 page carries the seller, the customer, the ticket it replaces,
 * each line, the tax per rate and the total. The venue's invoicing settings
 * show the series' numbers and refuse a prefix the tickets already use.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, string | number>) => (values ? `${key}:${Object.values(values).join("|")}` : key)
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({
    Field: ({ label, children }: { label: string; children: unknown }) => (
        <label>
            <span>{label}</span>
            {children as never}
        </label>
    )
}));

const { InvoiceRequest } = await import("@polaris-app/hospitality/src/screens/invoice-request");
const { InvoiceSheet } = await import("@polaris-app/hospitality/src/screens/invoice-page");
const { InvoiceSettingsFields, contactEmail, contactEmailValid, invoiceSettingsReady } = await import("@polaris-app/hospitality/src/screens/invoice-settings");

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";

const fields = {
    name: "Legal name",
    taxId: "Tax ID",
    address: "Address",
    postcode: "Postcode",
    city: "City",
    country: "Country",
    email: "Email",
    errors: { "invoice.errors.taxId": "Bad tax id", "invoice.errors.name": "Need a name", "invoice.errors.check": "Check it" } as Record<string, string>
};
const words = { title: "Need an invoice?", hint: "Until 31 December", open: "Request invoice", send: "Get the invoice", sending: "Issuing", failed: "Failed", fields };

const assign = vi.fn();

beforeEach(() => {
    assign.mockReset();
    Object.defineProperty(window, "location", { value: { ...window.location, assign }, configurable: true });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function fill(over: Record<string, string> = {}) {
    const values = { "Legal name": "Acme SL", "Tax ID": "B12345674", Address: "Calle Mayor 1", Postcode: "28013", City: "Madrid", ...over };
    for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("the guest's invoice request", () => {
    it("says what is wrong before sending anything", async () => {
        const fetch = vi.fn();
        vi.stubGlobal("fetch", fetch);
        render(<InvoiceRequest token={TOKEN} locale="en-US" words={words} />);
        fireEvent.click(screen.getByRole("button", { name: /Request invoice/ }));
        fill({ "Tax ID": "B12345675" });
        fireEvent.click(screen.getByRole("button", { name: "Get the invoice" }));
        expect(await screen.findByText("Bad tax id")).toBeTruthy();
        expect(screen.getByLabelText("Tax ID").getAttribute("aria-invalid")).toBe("true");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("sends the token and the details, and opens the invoice's page", async () => {
        const fetch = vi.fn(async () => new Response(JSON.stringify({ number: "F2026-000001", page: `/hospitality-link/f/${"T".repeat(32)}` }), { status: 200 }));
        vi.stubGlobal("fetch", fetch);
        render(<InvoiceRequest token={TOKEN} locale="en-US" words={words} />);
        fireEvent.click(screen.getByRole("button", { name: /Request invoice/ }));
        fill();
        fireEvent.click(screen.getByRole("button", { name: "Get the invoice" }));
        await waitFor(() => expect(assign).toHaveBeenCalledWith(`/hospitality-link/f/${"T".repeat(32)}`));
        const [url, init] = fetch.mock.calls[0] as unknown as [string, { body: string }];
        expect(url).toBe("/api/hospitality/invoice");
        expect(JSON.parse(init.body)).toEqual({ token: TOKEN, customer: expect.objectContaining({ name: "Acme SL", taxId: "B12345674", country: "ES" }) });
    });

    it("shows the server's sentence when it refuses, and never goes anywhere else", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Too late" }), { status: 409 })));
        render(<InvoiceRequest token={TOKEN} locale="en-US" words={words} />);
        fireEvent.click(screen.getByRole("button", { name: /Request invoice/ }));
        fill();
        fireEvent.click(screen.getByRole("button", { name: "Get the invoice" }));
        expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Too late");
        expect(assign).not.toHaveBeenCalled();
    });

    it("never follows a page outside the invoice pages", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ page: "https://evil.example/" }), { status: 200 })));
        render(<InvoiceRequest token={TOKEN} locale="en-US" words={words} />);
        fireEvent.click(screen.getByRole("button", { name: /Request invoice/ }));
        fill();
        fireEvent.click(screen.getByRole("button", { name: "Get the invoice" }));
        expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Failed");
        expect(assign).not.toHaveBeenCalled();
    });
});

describe("the invoice's A4 page", () => {
    it("carries the seller, the customer, the ticket it replaces, the lines and the tax per rate", () => {
        const t = ((key: string) => key) as never;
        const html = renderToStaticMarkup(
            <InvoiceSheet
                t={t}
                locale="es-ES"
                zone="Europe/Madrid"
                invoice={{
                    id: "i1",
                    kind: "full",
                    number: "F2026-000001",
                    issuedAt: "2026-11-30T23:30:00.000Z",
                    replacesTicketNo: "T2026-000041",
                    correctsNumber: null,
                    customer: { name: "Acme SL", taxId: "B12345674", address: "Calle Mayor 1", postcode: "28013", city: "Madrid", country: "ES", email: "" },
                    seller: { name: "Bar Pepe", businessName: "Pepe Hostelería SL", taxId: "B87654321", address: "Plaza 2" },
                    lines: [{ name: "<b>Paella</b>", quantity: 2, unitPrice: 1500, unitNet: 1364, total: 3000, taxRateBp: 1000 }],
                    adjustments: [],
                    taxes: [{ rateBp: 1000, base: 2727, amount: 273 }],
                    total: 3000,
                    currency: "EUR",
                    token: "t".repeat(32),
                    via: "guest"
                }}
            />
        );
        for (const text of ["Pepe Hostelería SL", "B87654321", "Acme SL", "B12345674", "28013 Madrid", "F2026-000001", "T2026-000041", "invoice.doc.fullTitle", "invoice.doc.byRate", "invoice.doc.printPdf"]) {
            expect(html).toContain(text);
        }
        expect(html).toContain("1 de diciembre de 2026");
        expect(html).toMatch(/27,27\s€/);
        expect(html).toMatch(/2,73\s€/);
        expect(html).toMatch(/30,00\s€/);
        expect(html).toContain("&lt;b&gt;Paella&lt;/b&gt;");
        expect(html).toContain("size: A4");
    });
});

describe("the venue's invoicing settings", () => {
    function Harness() {
        const [value, setValue] = useState({ businessName: "", taxId: "", address: "", phone: "", email: "", website: "", invoicePrefix: "F", invoiceRequestDays: null as number | null });
        return (
            <>
                <InvoiceSettingsFields value={value} onChange={setValue} ticketPrefix="T" />
                <output data-testid="ready">{String(invoiceSettingsReady(value, "T"))}</output>
            </>
        );
    }

    it("asks for the legal data, shows the series, and refuses the tickets' prefix", () => {
        render(<Harness />);
        expect(screen.getByText("invoice.settings.missing")).toBeTruthy();
        expect(screen.getByText(/invoice.settings.prefixHint:F\d{4}-000001\|FR\d{4}-000001/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText("invoice.settings.prefix"), { target: { value: "t" } });
        expect(screen.getByText("invoice.samePrefix")).toBeTruthy();
        expect(screen.getByTestId("ready").textContent).toBe("false");
        fireEvent.change(screen.getByLabelText("invoice.settings.prefix"), { target: { value: "fc" } });
        expect(screen.getByTestId("ready").textContent).toBe("true");
    });

    it("keeps the contact email trimmed and lowercased, optional, and holds the save on a broken one", () => {
        expect(contactEmail(" Ana@Bar.ES ")).toBe("ana@bar.es");
        expect(contactEmailValid(" Ana@Bar.ES ")).toBe(true);
        expect(contactEmailValid("")).toBe(true);
        expect(contactEmailValid("ana@")).toBe(false);
        render(<Harness />);
        fireEvent.change(screen.getByLabelText("invoice.settings.email"), { target: { value: "ana@" } });
        expect(screen.getByText("invoice.settings.badEmail")).toBeTruthy();
        expect(screen.getByTestId("ready").textContent).toBe("false");
        fireEvent.change(screen.getByLabelText("invoice.settings.email"), { target: { value: "ana@bar.es" } });
        expect(screen.queryByText("invoice.settings.badEmail")).toBeNull();
        expect(screen.getByTestId("ready").textContent).toBe("true");
    });
});
