// @vitest-environment jsdom
/**
 * The pass, rendered: one card per check with every station's lines, the
 * complete check first and drawn as ready, how many of its lines are ready
 * written out (never color alone), "Served" taking only the ready lines and
 * off the card at once with an undo, a check with nothing ready offering no
 * serve, and an empty pass saying what will appear.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
    answer: {
        ok: true,
        venueId: "venue-a",
        tickets: [] as object[],
        messages: [] as object[]
    } as Record<string, unknown>,
    submitted: [] as Array<{ kind: string; payload: { lineIds: string[]; served: boolean } }>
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
vi.mock("@polaris-app/hospitality/src/actions/kitchen", () => ({
    readPassScreenAction: vi.fn(async () => state.answer),
    ackMessageAction: vi.fn(),
    sendMessageAction: vi.fn(),
    readMessagesAction: vi.fn(),
    fireNowAction: vi.fn(async () => ({ ok: true }))
}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({
    useHospitalityFormat: () => ({ time: (iso: string) => iso.slice(11, 16) })
}));

const { ExpoScreen } = await import("@polaris-app/hospitality/src/screens/expo-screen");
const { fireNowAction } = await import("@polaris-app/hospitality/src/actions/kitchen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    state.submitted = [];
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const line = (id: string, status: "sent" | "ready", station = "kitchen") => ({
    id,
    name: `Dish ${id}`,
    quantity: 1,
    modifiers: [],
    note: "",
    course: 0,
    seat: 0,
    station,
    status,
    sentAt: ago(12),
    readyAt: status === "ready" ? ago(1) : null
});

describe("hospitality pass screen", () => {
    it("puts the complete check first, says how much of each is ready, and serves only the ready lines", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            messages: [],
            tickets: [
                {
                    orderId: "done",
                    table: "Mesa 2",
                    waiterName: "Ana",
                    pickupNo: null,
                    allergies: [],
                    lines: [line("a", "ready"), line("b", "ready", "bar")]
                },
                {
                    orderId: "half",
                    table: "Mesa 7",
                    waiterName: "Paco",
                    pickupNo: null,
                    allergies: [],
                    lines: [line("c", "ready"), line("d", "sent", "bar")]
                },
                {
                    orderId: "none",
                    table: "",
                    waiterName: "",
                    pickupNo: 12,
                    allergies: [],
                    lines: [line("e", "sent")]
                }
            ]
        };
        render(
            <ToastProvider>
                <ExpoScreen />
            </ToastProvider>
        );
        const done = await screen.findByRole("article", { name: "Mesa 2" });
        expect(done.getAttribute("data-complete")).toBe("true");
        expect(within(done).getByText("pass.allReady")).toBeTruthy();
        const half = screen.getByRole("article", { name: "Mesa 7" });
        expect(half.getAttribute("data-complete")).toBeNull();
        expect(within(half).getByText("pass.readyOf:1,2")).toBeTruthy();
        // Each line says where it is made and whether it is waiting at the pass.
        expect(within(half).getByText("stations.bar")).toBeTruthy();
        expect(half.querySelectorAll("[data-line-status=ready]")).toHaveLength(1);
        // A takeaway is named by its number.
        const pickup = screen.getByRole("article", { name: "#12" });
        expect(
            (within(pickup).getByRole("button", { name: /pass.nothingReady/ }) as HTMLButtonElement)
                .disabled
        ).toBe(true);

        fireEvent.click(within(half).getByRole("button", { name: /pass.serveReady/ }));
        expect(state.submitted).toEqual([
            expect.objectContaining({ kind: "serve", payload: { lineIds: ["c"], served: true } })
        ]);
        // Off the card at once, with the undo in the toolbar.
        expect(
            within(screen.getByRole("article", { name: "Mesa 7" })).queryByText("Dish c")
        ).toBeNull();
        expect(screen.getByRole("button", { name: /pass.undo/ })).toBeTruthy();
    });

    it("says what will appear when nothing is at the pass", async () => {
        state.answer = { ok: true, venueId: "venue-a", tickets: [], messages: [] };
        render(
            <ToastProvider>
                <ExpoScreen />
            </ToastProvider>
        );
        expect(await screen.findByText("pass.empty")).toBeTruthy();
        expect(screen.getByText("pass.emptyHint")).toBeTruthy();
    });

    it("says orders only print, so nothing comes to the pass, with a manager's way to change it", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            tickets: [],
            messages: [],
            passStep: true,
            prepMode: "print"
        };
        render(
            <ToastProvider>
                <ExpoScreen manager />
            </ToastProvider>
        );
        expect(await screen.findByText(/steps\.printOnlyHint/)).toBeTruthy();
        expect(screen.getByRole("link", { name: "steps.change" }).getAttribute("href")).toBe(
            "/hospitality/settings/stations"
        );
        expect(screen.queryByText("pass.emptyHint")).toBeNull();
    });

    it("holds a dish split across stations off the serve until every station has bumped its part", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            messages: [],
            tickets: [
                {
                    orderId: "split",
                    table: "Mesa 3",
                    waiterName: "Ana",
                    pickupNo: null,
                    allergies: [],
                    lines: [
                        {
                            ...line("patty", "ready", "kitchen"),
                            name: "Burger",
                            dish: { root: "patty", name: "Burger", ready: false, waiting: ["bar"] }
                        },
                        {
                            ...line("fries", "sent", "bar"),
                            name: "Fries",
                            dish: { root: "patty", name: "Burger", ready: false, waiting: ["bar"] }
                        }
                    ]
                }
            ]
        };
        render(
            <ToastProvider>
                <ExpoScreen />
            </ToastProvider>
        );
        const card = await screen.findByRole("article", { name: "Mesa 3" });
        // The bumped part names the whole dish and says which station it is still waiting on; not offered as ready.
        expect(within(card).getByText("kitchen.partOf:Burger")).toBeTruthy();
        // Both the bumped part and the one still cooking read the same wait, so it shows beside each.
        expect(within(card).getAllByText("pass.dishWaiting:stations.bar")).toHaveLength(2);
        expect(
            card.querySelectorAll("[data-line-status=ready] svg[aria-label='pass.lineReady']")
        ).toHaveLength(0);
        expect(
            (within(card).getByRole("button", { name: /pass.nothingReady/ }) as HTMLButtonElement)
                .disabled
        ).toBe(true);
    });

    it("greys a line held back for its prep time and lets it out early with Fire now", async () => {
        const releaseAt = new Date(Date.now() + 5 * 60_000).toISOString();
        state.answer = {
            ok: true,
            venueId: "venue-a",
            messages: [],
            tickets: [
                {
                    orderId: "held",
                    table: "Mesa 9",
                    waiterName: "Paco",
                    pickupNo: null,
                    allergies: [],
                    lines: [
                        {
                            ...line("dessert", "sent", "kitchen"),
                            name: "Tarta",
                            releaseAt,
                            dish: null
                        }
                    ]
                }
            ]
        };
        render(
            <ToastProvider>
                <ExpoScreen />
            </ToastProvider>
        );
        const card = await screen.findByRole("article", { name: "Mesa 9" });
        expect(within(card).getByText(/pass\.firesIn:\d+/)).toBeTruthy();
        expect(card.querySelector("[data-held]")).not.toBeNull();
        fireEvent.click(within(card).getByRole("button", { name: /pass\.fireNow:1/ }));
        await waitFor(() => expect(fireNowAction).toHaveBeenCalledWith({ lineIds: ["dessert"] }));
    });
});
