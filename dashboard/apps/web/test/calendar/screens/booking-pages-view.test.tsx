// @vitest-environment jsdom

/**
 * The booking pages as a table: searched by name or address, sorted by any
 * column, and the taking-bookings switch moving at once and moving back when
 * the server says no.
 */

import "@/components/app-host/client";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingPageView } from "@polaris-app/calendar/src/lib/scheduling-wire";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })
}));
vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
        <a href={href} {...rest}>
            {children as never}
        </a>
    )
}));

let pages: BookingPageView[] = [];
const update = vi.fn();

vi.mock("@polaris-app/calendar/src/actions/instance", () => ({
    loadInstanceSettingsAction: async () => ({
        ok: true,
        settings: { allowSubscriptions: true, allowBooking: true, suggested: [] },
        canManage: false
    })
}));
vi.mock("@polaris-app/calendar/src/actions/calendars", () => ({
    listCalendarsAction: async () => ({ ok: true, calendars: [] })
}));
vi.mock("@polaris-app/calendar/src/actions/booking", () => ({
    linkBaseAction: async () => ({ ok: true, base: "https://polaris.example.test" }),
    listBookingPagesAction: async () => ({ ok: true, pages }),
    updateBookingPageAction: (id: string, input: unknown) => update(id, input),
    duplicateBookingPageAction: async () => ({ ok: false, error: "not in this test" }),
    deleteBookingPageAction: async () => ({ ok: false, error: "not in this test" })
}));

const { newDraft } = await import("@polaris-app/calendar/src/screens/booking/model");
const { dropCached } = await import("@polaris-app/calendar/src/screens/cached-read");
const { BookingPagesView, arrangeBookingPages } = await import(
    "@polaris-app/calendar/src/screens/booking/booking-pages-view"
);

function page(overrides: Partial<BookingPageView>): BookingPageView {
    const { accessCode: _code, clearCode: _clear, ...draft } = newDraft(
        "Europe/Madrid",
        "11111111-1111-4111-8111-111111111111"
    );
    return {
        ...draft,
        id: "fixture-page",
        slug: "fixture",
        title: "Fixture page",
        hasAccessCode: false,
        updatedAt: "2026-01-02T10:00:00.000Z",
        upcoming: 0,
        ...overrides
    } as BookingPageView;
}

const FIXTURES = [
    page({
        id: "a",
        title: "Intro call",
        slug: "intro",
        durationMinutes: 15,
        upcoming: 4,
        updatedAt: "2026-03-01T10:00:00.000Z"
    }),
    page({
        id: "b",
        title: "Deep dive",
        slug: "workshop",
        durationMinutes: 90,
        upcoming: 0,
        enabled: false,
        updatedAt: "2026-05-01T10:00:00.000Z"
    }),
    page({
        id: "c",
        title: "Office hours",
        slug: "office",
        durationMinutes: 30,
        upcoming: 9,
        visibility: "public",
        updatedAt: "2026-01-01T10:00:00.000Z"
    })
];

async function settle(): Promise<void> {
    await act(async () => {
        for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
}

/** The page titles in the order the table draws them. */
function titles(): string[] {
    const table = screen.getByRole("table", { name: "Booking pages" });
    return within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("link")[0]!.textContent ?? "");
}

/** Whether the row's taking-bookings switch reads as on. */
function checked(title: string): string | null {
    return screen
        .getByRole("switch", { name: `Taking bookings: ${title}` })
        .getAttribute("aria-checked");
}

beforeEach(() => {
    pages = FIXTURES.map((entry) => ({ ...entry }));
    dropCached();
    update.mockReset();
});

afterEach(() => cleanup());

describe("arrangeBookingPages", () => {
    type Order = Parameters<typeof arrangeBookingPages>[1]["sort"]["order"];
    const ids = (query: string, order: Order = "name", direction: "asc" | "desc" = "asc") =>
        arrangeBookingPages(FIXTURES, { query, sort: { order, direction } }).map(
            (entry) => entry.id
        );
    const sorted = (order: Order, direction: "asc" | "desc") => ids("", order, direction);

    it("finds a page by its name or by its address, in any case", () => {
        expect(ids("  INTRO ")).toEqual(["a"]);
        expect(ids("workshop")).toEqual(["b"]);
        expect(ids("nothing like it")).toEqual([]);
    });

    it("sorts by each column, both ways", () => {
        expect(sorted("name", "asc")).toEqual(["b", "a", "c"]);
        expect(sorted("name", "desc")).toEqual(["c", "a", "b"]);
        expect(sorted("length", "asc")).toEqual(["a", "c", "b"]);
        expect(sorted("upcoming", "desc")).toEqual(["c", "a", "b"]);
        expect(sorted("updated", "desc")).toEqual(["b", "a", "c"]);
        expect(sorted("visibility", "desc")).toEqual(["c", "b", "a"]);
        // Ascending puts the pages taking bookings first, then by name.
        expect(sorted("enabled", "asc")).toEqual(["a", "c", "b"]);
    });

    it("leaves the list it was given as it was", () => {
        const before = FIXTURES.map((entry) => entry.id);
        sorted("updated", "asc");
        expect(FIXTURES.map((entry) => entry.id)).toEqual(before);
    });
});

describe("BookingPagesView", () => {
    async function draw(): Promise<void> {
        render(
            <MessagesWrapper>
                <BookingPagesView />
            </MessagesWrapper>
        );
        await settle();
    }

    it("searches and sorts the table from its header", async () => {
        await draw();
        expect(titles()).toEqual(["Deep dive", "Intro call", "Office hours"]);

        fireEvent.click(screen.getByRole("button", { name: "Upcoming" }));
        expect(titles()).toEqual(["Office hours", "Intro call", "Deep dive"]);
        fireEvent.click(screen.getByRole("button", { name: "Upcoming" }));
        expect(titles()).toEqual(["Deep dive", "Intro call", "Office hours"]);

        fireEvent.change(screen.getByRole("searchbox", { name: "Search booking pages" }), {
            target: { value: "office" }
        });
        expect(titles()).toEqual(["Office hours"]);

        fireEvent.change(screen.getByRole("searchbox", { name: "Search booking pages" }), {
            target: { value: "no such page" }
        });
        expect(screen.queryByRole("table")).toBeNull();
        expect(screen.getByText("No booking page matches")).toBeTruthy();
    });

    it("opens a page's settings from its name", async () => {
        await draw();
        expect(screen.getByRole("link", { name: "Intro call" }).getAttribute("href")).toBe(
            "/calendar/booking/a"
        );
    });

    it("switches a page off at once and keeps it off when the server agrees", async () => {
        update.mockImplementation(async (id: string) => ({
            ok: true,
            page: { ...pages.find((entry) => entry.id === id)!, enabled: false }
        }));
        await draw();
        const toggle = screen.getByRole("switch", { name: "Taking bookings: Intro call" });
        expect(toggle.getAttribute("aria-checked")).toBe("true");

        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        await settle();

        expect(update).toHaveBeenCalledWith("a", expect.objectContaining({ enabled: false }));
        expect(checked("Intro call")).toBe("false");
    });

    it("puts the switch back and says why when the server refuses", async () => {
        update.mockImplementation(async () => ({ ok: false, error: "fixture: not allowed" }));
        await draw();
        const toggle = screen.getByRole("switch", { name: "Taking bookings: Intro call" });

        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        await settle();

        expect(checked("Intro call")).toBe("true");
        expect(screen.getByText("fixture: not allowed")).toBeTruthy();
        // The other rows were not touched by the rollback.
        expect(checked("Deep dive")).toBe("false");
    });

    it("offers to create the first page when there is none", async () => {
        pages = [];
        await draw();
        expect(screen.getByText("No booking pages yet")).toBeTruthy();
        expect(
            screen
                .getAllByRole("link", { name: "New booking page" })
                .some((link) => link.getAttribute("href") === "/calendar/booking/new")
        ).toBe(true);
    });
});
