// @vitest-environment jsdom
/**
 * The kitchen screen, rendered: a titled toolbar with the ticket count, a grid
 * of tickets whose header turns amber then red as the wait grows (with the
 * minutes always written beside a clock, so color is never the only cue), an
 * empty state that says what will appear, and a failed first load that offers
 * a retry. Light and dark only differ by the design tokens, so both themes
 * draw the same tickets.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

Element.prototype.scrollIntoView ??= () => undefined;

const state = vi.hoisted(() => ({
    answer: { ok: true, venueId: "venue-a", tickets: [] as object[] } as {
        ok: boolean;
        venueId?: string;
        tickets?: object[];
        error?: string;
    },
    submitted: [] as Array<{ kind: string; payload: { lineIds: string[]; ready: boolean } }>
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>, fallback: string) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? fallback);
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({
    useHospitalityLive: () => undefined,
    useHospitalityMode: () => ["standard", () => undefined]
}));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({
    useOfflineQueue: () => ({
        waiting: 0,
        submit: async (ops: typeof state.submitted) => (
            state.submitted.push(...ops),
            { refused: [], left: 0 }
        )
    })
}));
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({
    readKitchenScreenAction: vi.fn(async () => state.answer)
}));
vi.mock("@polaris-app/hospitality/src/actions/kitchen", () => ({
    ackMessageAction: vi.fn(),
    sendMessageAction: vi.fn(),
    readMessagesAction: vi.fn()
}));
// The paper still owed is not what this file checks, and loading it here brings in the print outbox.
vi.mock("@polaris-app/hospitality/src/screens/print-jobs", () => ({ PrintJobs: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/sold-out-panel", () => ({
    SoldOutButton: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({
    useHospitalityFormat: () => ({ time: (iso: string) => iso.slice(11, 16) })
}));

const { KitchenScreen } = await import("@polaris-app/hospitality/src/screens/kitchen-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    state.submitted = [];
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const line = (id: string, sentAt: string) => ({
    id,
    quantity: 2,
    name: `Dish ${id}`,
    seat: 0,
    remake: false,
    modifiers: [],
    note: "",
    sentAt,
    clash: []
});

describe.each(["light", "dark"])("hospitality kitchen screen (%s)", (theme) => {
    it("draws a titled grid of tickets that age from calm to amber to red", async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                { orderId: "a", table: "Table 1", allergies: [], lines: [line("1", ago(2))] },
                { orderId: "b", table: "Table 2", allergies: [], lines: [line("2", ago(12))] },
                { orderId: "c", table: "Table 3", allergies: [], lines: [line("3", ago(25))] }
            ]
        };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("tabs.kitchen");
        const calm = await screen.findByRole("article", { name: "Table 1" });
        const late = screen.getByRole("article", { name: "Table 2" });
        const overdue = screen.getByRole("article", { name: "Table 3" });
        expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("kitchen.count:3");
        expect(calm.querySelector("header")!.className).toContain("bg-success-soft");
        expect(late.querySelector("header")!.className).toContain("bg-warning-solid");
        expect(overdue.querySelector("header")!.className).toContain("bg-danger-solid");
        // The wait is written, not only colored, and the quantity lines up in tabular figures.
        expect(
            within(overdue).getByText("kitchen.minutes:25").closest("span")!.className
        ).toContain("tabular-nums");
        expect(within(calm).getByText("2").className).toContain("tabular-nums");
        // Every tap target keeps its touch size.
        for (const button of within(calm).getAllByRole("button"))
            expect(button.className).toMatch(/min-h-1[14]|pointer:coarse/);
    });

    it("heads each course when a ticket holds more than one, and writes allergies in full", async () => {
        // BUG-0112: courses fired at different times were one mixed list, and a long allergy list was cut off.
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                {
                    orderId: "a",
                    table: "Table 1",
                    allergies: ["gluten", "milk", "eggs", "nuts"],
                    lines: [
                        { ...line("2", ago(1)), course: 2 },
                        { ...line("1", ago(9)), course: 1 },
                        { ...line("0", ago(9)), course: 0 }
                    ]
                },
                {
                    orderId: "b",
                    table: "Table 2",
                    allergies: [],
                    lines: [
                        { ...line("3", ago(2)), course: 1 },
                        { ...line("4", ago(2)), course: 1 }
                    ]
                }
            ]
        };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        const mixed = await screen.findByRole("article", { name: "Table 1" });
        const headings = [...mixed.querySelectorAll("[data-course-heading]")].map(
            (h) => h.textContent
        );
        expect(headings).toEqual(["order.courses.0", "order.courses.1", "order.courses.2"]);
        // Each dish sits under its own course, earliest course first.
        const order = [...mixed.querySelectorAll("li")].map((li) => li.textContent);
        expect(order.indexOf("order.courses.1")).toBeLessThan(
            order.findIndex((x) => x?.includes("Dish 1"))
        );
        expect(order.findIndex((x) => x?.includes("Dish 1"))).toBeLessThan(
            order.indexOf("order.courses.2")
        );
        // A single course needs no heading.
        expect(
            screen.getByRole("article", { name: "Table 2" }).querySelector("[data-course-heading]")
        ).toBeNull();
        // The allergy band wraps rather than truncating, and dish names wrap on the TV.
        const band = within(mixed).getByRole("alert");
        expect(band.innerHTML).not.toContain("truncate");
        expect(within(mixed).getByText("Dish 1").className).toContain("break-words");
    });

    it("sums what is on the go, marks a ticket behind its usual time, and shows what the floor said", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                {
                    orderId: "a",
                    table: "Table 1",
                    allergies: [],
                    lines: [{ ...line("1", ago(30)), name: "Croquetas" }]
                },
                {
                    orderId: "b",
                    table: "Table 2",
                    allergies: [],
                    lines: [
                        { ...line("2", ago(2)), name: "Croquetas" },
                        { ...line("3", ago(2)), name: "Salmorejo", quantity: 1 }
                    ]
                }
            ],
            pace: {
                liveMinutes: 8,
                liveCount: 12,
                dishes: [{ name: "Croquetas", minutes: 10, count: 9 }]
            },
            messages: [
                {
                    id: "m1",
                    to: "kitchen",
                    from: "floor",
                    body: "Marcha la 5",
                    fromName: "Ana",
                    at: "2026-11-29T20:10:00.000Z",
                    ackAt: null,
                    ackByName: ""
                },
                {
                    id: "m2",
                    to: "kitchen",
                    from: "floor",
                    body: "Already read",
                    fromName: "Ana",
                    at: "2026-11-29T20:00:00.000Z",
                    ackAt: "2026-11-29T20:01:00.000Z",
                    ackByName: "Paco"
                },
                {
                    id: "m3",
                    to: "floor",
                    from: "kitchen",
                    body: "For the floor",
                    fromName: "Paco",
                    at: "2026-11-29T20:00:00.000Z",
                    ackAt: null,
                    ackByName: ""
                }
            ]
        } as never;
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        const totals = await screen.findByRole("region", { name: "kitchen.totals" });
        expect(totals.textContent).toContain("4Croquetas");
        expect(totals.textContent).toContain("1Salmorejo");
        // Thirty minutes on a dish that usually takes ten is behind; two minutes is not.
        expect(
            screen.getByRole("article", { name: "Table 1" }).querySelector("[data-behind]")
        ).not.toBeNull();
        expect(
            screen.getByRole("article", { name: "Table 2" }).querySelector("[data-behind]")
        ).toBeNull();
        expect(screen.getByRole("button", { name: "kitchen.paceOpen" }).textContent).toContain(
            "kitchen.paceLive:8"
        );
        // Only what was sent here and not yet taken stands above the tickets.
        const strip = screen.getByRole("list", { name: "messages.incoming" });
        expect(strip.textContent).toContain("Marcha la 5");
        expect(strip.textContent).not.toContain("Already read");
        expect(strip.textContent).not.toContain("For the floor");
        expect(within(strip).getByRole("button", { name: /messages.ack/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: /messages.send/ })).toBeTruthy();
    });

    it("shows the check's note above the lines, written in full", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                {
                    orderId: "a",
                    table: "Table 1",
                    allergies: [],
                    note: "Birthday - bring the cake with the desserts",
                    lines: [line("1", ago(2))]
                },
                { orderId: "b", table: "Table 2", allergies: [], lines: [line("2", ago(2))] }
            ]
        };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        const noted = await screen.findByRole("article", { name: "Table 1" });
        const note = within(noted).getByText("Birthday - bring the cake with the desserts");
        expect(note.className).toContain("break-words");
        expect(note.closest("[data-check-note]")!.className).toContain("text-warning-ink");
        expect(
            screen.getByRole("article", { name: "Table 2" }).querySelector("[data-check-note]")
        ).toBeNull();
    });

    it("says what will appear when nothing is waiting", async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        state.answer = { ok: true, venueId: "venue-a", tickets: [] };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        expect(await screen.findByText("kitchen.empty")).toBeTruthy();
        expect(screen.getByText("kitchen.emptyHint")).toBeTruthy();
    });

    it("offers a retry when the first load fails", async () => {
        state.answer = { ok: false, error: "server away" };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        await waitFor(() => expect(screen.getByText("server away")).toBeTruthy());
        expect(screen.getByRole("button", { name: "actions.retry" })).toBeTruthy();
    });
});

describe("hospitality kitchen screen when orders only print", () => {
    const stations = [
        { key: "kitchen", kind: "kitchen", label: "Kitchen" },
        { key: "bar", kind: "bar", label: "Bar" }
    ];

    it("says nothing is tracked here and gives a manager the way to change it", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [],
            stations,
            prepStep: true,
            prepMode: "print",
            printOnly: ["kitchen", "bar"]
        } as typeof state.answer;
        render(
            <ToastProvider>
                <KitchenScreen manager />
            </ToastProvider>
        );
        expect(await screen.findByText(/steps\.printOnlyHint/)).toBeTruthy();
        expect(screen.getByRole("link", { name: "steps.change" }).getAttribute("href")).toBe(
            "/hospitality/settings/stations"
        );
        // The empty state no longer promises orders that will never come.
        expect(screen.queryByText("kitchen.emptyHint")).toBeNull();
    });

    it("tells anyone else who can change it, with no link they cannot use", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [],
            stations,
            prepStep: true,
            prepMode: "print",
            printOnly: ["kitchen", "bar"]
        } as typeof state.answer;
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        expect((await screen.findByText(/steps\.printOnlyHint/)).textContent).toContain(
            "steps.askManager"
        );
        expect(screen.queryByRole("link", { name: "steps.change" })).toBeNull();
    });

    it("keeps the usual screen while only one station prints and all of them are shown", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [],
            stations,
            prepStep: true,
            prepMode: "screen",
            printOnly: ["bar"]
        } as typeof state.answer;
        render(
            <ToastProvider>
                <KitchenScreen manager />
            </ToastProvider>
        );
        expect(await screen.findByText("kitchen.emptyHint")).toBeTruthy();
        expect(screen.queryByText(/steps\.printOnly/)).toBeNull();
    });
});

describe("hospitality kitchen screen pinned to one station", () => {
    const stations = [
        { key: "kitchen", kind: "kitchen", label: "Kitchen" },
        { key: "bar", kind: "bar", label: "Bar" }
    ];

    it("shows only the station a manager pinned it to, and offers no picker", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [],
            stations,
            pinned: "bar"
        } as typeof state.answer;
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        expect(await screen.findByText("Bar")).toBeTruthy();
        expect(screen.queryByRole("combobox", { name: "kitchen.station" })).toBeNull();
    });

    it("names the dish a bumped part belongs to when it is made at another station", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                {
                    orderId: "a",
                    table: "Table 1",
                    allergies: [],
                    lines: [{ ...line("1", ago(2)), name: "Fries", dish: "Burger" }]
                }
            ]
        } as typeof state.answer;
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        const ticket = await screen.findByRole("article", { name: "Table 1" });
        expect(within(ticket).getByText("kitchen.partOf:Burger")).toBeTruthy();
    });
});

describe("hospitality kitchen screen bump bar", () => {
    it("selects the next ticket with the arrow key and bumps it with Enter", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [
                { orderId: "a", table: "Table 1", allergies: [], lines: [line("1", ago(2))] },
                { orderId: "b", table: "Table 2", allergies: [], lines: [line("2", ago(2))] }
            ]
        };
        render(
            <ToastProvider>
                <KitchenScreen />
            </ToastProvider>
        );
        await screen.findByRole("article", { name: "Table 1" });
        fireEvent.keyDown(window, { key: "ArrowRight" });
        expect(screen.getByRole("article", { name: "Table 1" }).getAttribute("aria-current")).toBe(
            "true"
        );
        fireEvent.keyDown(window, { key: "Enter" });
        await waitFor(() =>
            expect(state.submitted).toEqual([
                expect.objectContaining({ kind: "mark", payload: { lineIds: ["1"], ready: true } })
            ])
        );
        // Selection moves on to the ticket that took its place.
        expect(screen.getByRole("article", { name: "Table 2" }).getAttribute("aria-current")).toBe(
            "true"
        );
    });
});
