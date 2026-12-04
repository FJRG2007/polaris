// @vitest-environment jsdom
/**
 * The guest's booking form: an empty field is marked required (never called
 * wrong) and the send waits for every field; a typed value that fails says
 * what to type; the name is tidied on leaving the field; a booking is sent
 * once with the page's id, a retry after a refusal sends the same id, and the
 * venue's refusal is said in words the guest can act on.
 */

import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookingForm, type BookingWords } from "@polaris-app/hospitality/src/screens/booking-form";

const SLUG = "A".repeat(24);
const words: BookingWords = {
    title: "Book a table", name: "Name", phone: "Phone", phoneHint: "We call here", party: "People", fewer: "Fewer", more: "More", day: "Day", time: "Time", note: "Note", notePlaceholder: "",
    required: "Required", invalidName: "Type a name.", invalidPhone: "Digits only.", invalidDay: "Pick a day.", invalidTime: "Pick a time.", send: "Book", sending: "Booking...",
    doneTitle: "Table booked", done: "{name}, table for {party} on {when}.", another: "Book another", maxParty: "Over {count}, call.", privacy: "Only to {venue}.",
    errors: { past: "Passed.", tooSoon: "Too soon.", tooFar: "Too far.", tooMany: "Too many.", gone: "Gone.", invalid: "Check.", slow: "Slow.", offline: "Offline." }
};
const page = { venue: { name: "Bar Sol", address: "Calle Feria 1" }, maxParty: 3, today: "2026-12-04", lastDay: "2027-02-02" };
const fetchMock = vi.fn();

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const form = () => render(<BookingForm slug={SLUG} page={page} locale="en-US" words={words} />);
const sent = (call: number) => JSON.parse((fetchMock.mock.calls[call]![1] as { body: string }).body) as Record<string, unknown>;

describe("the booking form", () => {
    it("marks empty fields required and sends nothing until they are filled", async () => {
        const user = userEvent.setup();
        form();
        expect(screen.getByRole("heading", { name: "Bar Sol" })).toBeTruthy();
        expect(screen.getByText("Only to Bar Sol.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Book" }).getAttribute("aria-disabled")).toBe("true");
        await user.click(screen.getByRole("button", { name: "Book" }));
        expect(screen.getAllByText("Required")).toHaveLength(3);
        expect(screen.queryByText("Digits only.")).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("says what to type for a wrong phone, tidies the name, and caps the party at the venue's largest", async () => {
        const user = userEvent.setup();
        form();
        await user.type(screen.getByLabelText("Phone"), "12");
        await user.tab();
        expect(screen.getByText("Digits only.")).toBeTruthy();
        await user.type(screen.getByLabelText("Name"), "  ana   garcía");
        await user.tab();
        expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ana García");
        await user.click(screen.getByRole("button", { name: "More" }));
        expect(screen.getByRole("button", { name: "More" }).hasAttribute("disabled")).toBe(true);
        expect(screen.getByText("Over 3, call.")).toBeTruthy();
    });

    it("books with one id, says the venue's refusal, and retries with the same id", async () => {
        const user = userEvent.setup();
        fetchMock
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: "tooSoon" }), { status: 409 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, at: "2026-12-05T20:30:00.000Z" }), { status: 200 }));
        form();
        await user.type(screen.getByLabelText("Name"), "Ana");
        await user.type(screen.getByLabelText("Phone"), "600112233");
        await user.type(screen.getByLabelText("Time"), "21:30");
        await user.click(screen.getByRole("button", { name: "Book" }));
        expect(await screen.findByText("Too soon.")).toBeTruthy();
        expect(sent(0)).toMatchObject({ slug: SLUG, name: "Ana", phone: "600112233", partySize: 2, day: "2026-12-04", time: "21:30" });
        await user.click(screen.getByRole("button", { name: "Book" }));
        expect(await screen.findByText("Table booked")).toBeTruthy();
        expect(sent(1).id).toBe(sent(0).id);
        expect(fetchMock.mock.calls[0]![0]).toBe("/api/hospitality/booking");
    });
});
