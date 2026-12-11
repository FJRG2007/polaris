// @vitest-environment jsdom

/**
 * The calculator in the search panel, drawn as Raycast draws it: one card under
 * "Calculator", what was typed on the left and the answer on the right, a pill
 * under each saying what it is. Enter copies the answer, Ctrl+Enter puts it in
 * the search, Ctrl+K opens its actions - while Tab and Enter still take a
 * half-typed command, and Tab asks Polar (the "Quick AI" hint in the field).
 */

import { MessagesWrapper } from "../setup/i18n";
import { CommandPalette } from "@/components/command-palette";
import { calculationWords } from "@/components/calculation-card";
import { forgetCurrencyRates } from "@/lib/search/use-currency-rates";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const push = vi.fn();
const show = vi.fn();
const writeText = vi.fn(async (_text: string) => undefined);

vi.mock("@/app/(app)/launcher-item-actions", () => ({
    listLauncherItemsAction: async () => ({ items: [] }),
    saveLauncherItemAction: async () => ({ items: [] }),
    orderLauncherFavoritesAction: async () => ({ items: [] }),
    resetLauncherRankingAction: async () => ({ ok: true })
}));
vi.mock("@/app/(app)/quicklink-actions", () => ({
    listQuicklinksAction: async () => ({ quicklinks: [], orgs: [] }),
    saveQuicklinkAction: async () => ({ quicklinks: [] }),
    deleteQuicklinkAction: async () => ({ quicklinks: [] }),
    importQuicklinksAction: async () => ({ quicklinks: [], added: 0, skipped: 0, rejected: 0 })
}));
vi.mock("@/app/(app)/snippet-actions", () => ({
    listSnippetsAction: async () => ({ snippets: [], orgs: [] }),
    saveSnippetAction: async () => ({ snippets: [] }),
    deleteSnippetAction: async () => ({ snippets: [] }),
    importSnippetsAction: async () => ({ snippets: [], added: 0, skipped: 0, rejected: 0 })
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push }),
    usePathname: () => "/home"
}));

vi.mock("@polaris/ui", async (original) => ({
    ...(await original<typeof import("@polaris/ui")>()),
    useToast: () => ({ show, dismiss: vi.fn() })
}));

vi.mock("@/app/(app)/search-actions", () => ({
    clearSearchHistoryAction: vi.fn(async () => ({})),
    forgetSearchAction: vi.fn(async () => ({})),
    listRecentSearchesAction: vi.fn(async () => ({ recent: [] })),
    recordSearchAction: vi.fn(async () => ({}))
}));

// The hidden "Locked chats" lookup is a server action; no reader here hid it.
vi.mock("@/app/(app)/chat/lock-actions", () => ({
    searchLockAction: async () => null,
    openLockedChatsAction: async () => ({ error: "wrong" })
}));
vi.mock("@/app/(app)/tour-actions", () => ({
    markOverviewAction: vi.fn(async () => undefined),
    shouldOfferOverviewAction: vi.fn(async () => false)
}));

// jsdom draws nothing, so it has no scrolling to do.
Element.prototype.scrollIntoView = () => undefined;

beforeEach(() => {
    try {
        window.localStorage.clear();
    } catch {
        // No storage in this environment; the panel works without it.
    }
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ hits: [], resources: [] }))
    );
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function openField(appIds: string[] = ["deploy", "tasks"]): Promise<HTMLInputElement> {
    render(<CommandPalette appIds={appIds} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    return (await screen.findByRole("combobox")) as HTMLInputElement;
}

function card(): HTMLElement | null {
    return screen.queryByTestId("search-calculation-card");
}

/** The card's two sides: the big text and the pill of each. */
function sides(): { question: string; questionPill: string; answer: string; answerPill: string } {
    const drawn = card();
    if (!drawn) throw new Error("no card");
    const [left, , right] = Array.from(drawn.children) as HTMLElement[];
    const [question, questionPill] = Array.from(left!.children).map((node) => node.textContent ?? "");
    const [answer, answerPill] = Array.from(right!.children).map((node) => node.textContent ?? "");
    return { question: question!, questionPill: questionPill!, answer: answer!, answerPill: answerPill! };
}

describe("the calculator card", () => {
    it("draws the question on the left and the answer on the right, under Calculator, and leads the list", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "12*3+4" } });

        const drawn = card();
        expect(drawn?.getAttribute("role")).toBe("option");
        expect(drawn?.getAttribute("aria-label")).toBe("12*3+4 = 40. Enter copies it.");
        expect(screen.getAllByRole("option")[0]).toBe(drawn);
        expect(screen.getByRole("group", { name: "Calculator" })).toBeTruthy();
        expect(sides()).toEqual({ question: "12*3+4", questionPill: "12 × 3+4", answer: "40", answerPill: "Answer" });
        expect(field.value).toBe("12*3+4");
        expect(screen.queryByTestId("search-calculation-ghost")).toBeNull();
        expect(screen.getByText("Copy Answer")).toBeTruthy();
    });

    it.each(["12*", "abc", "42", "/tasks", "@ana", "1/0", "1,000 + 1", "12,345"])(
        "draws nothing for %j",
        async (input) => {
            const field = await openField();
            fireEvent.change(field, { target: { value: input } });
            expect(card()).toBeNull();
        }
    );

    it("dims the words the calculator reads past", () => {
        expect(calculationWords("12pm here in london").map((word) => [word.text, word.dim])).toEqual([
            ["12pm", false],
            [" ", false],
            ["here", true],
            [" ", false],
            ["in", true],
            [" ", false],
            ["london", false]
        ]);
    });

    it("copies the answer on Enter and on a click, keeping the sum in the field", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "0.1+0.2" } });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(writeText).toHaveBeenCalledWith("0.3");
        await waitFor(() =>
            expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: "0.3 copied to the clipboard" }))
        );
        expect(field.value).toBe("0.1+0.2");

        writeText.mockClear();
        fireEvent.change(field, { target: { value: "10/4" } });
        fireEvent.click(card()!);
        expect(writeText).toHaveBeenCalledWith("2.5");
        expect(document.activeElement).toBe(field);
    });

    it("puts the answer in the search on Ctrl+Enter, to go on working with it", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "1,5 * 1000" } });
        fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
        expect(field.value).toBe("1500");
        await waitFor(() => expect(field.selectionStart).toBe(4));
        expect(writeText).not.toHaveBeenCalled();
    });

    it("opens its actions on Ctrl+K: copy, put in the search, copy the question too", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "(2+3)^2" } });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        const panel = screen.getByRole("group", { name: "Answer actions" });
        expect(within(panel).getAllByRole("option").map((option) => option.getAttribute("aria-label"))).toEqual([
            "Copy Answer",
            "Put Answer in Search",
            "Copy Question and Answer"
        ]);
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(writeText).toHaveBeenCalledWith("(2+3)^2 = 25");
        expect(screen.queryByRole("group", { name: "Answer actions" })).toBeNull();

        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(field.value).toBe("25");
    });

    it("closes the actions on Escape without closing the search", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "2+2" } });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.keyDown(field, { key: "Escape" });
        expect(screen.queryByRole("group", { name: "Answer actions" })).toBeNull();
        expect(card()).toBeTruthy();
    });

    it("keeps a copied answer in the recent searches, with its result, to work out again", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "1.75 as fraction" } });
        expect(sides().answerPill).toBe("Fraction");
        fireEvent.keyDown(field, { key: "Enter" });
        expect(writeText).toHaveBeenCalledWith("7/4");
        fireEvent.change(field, { target: { value: "" } });
        fireEvent.click(await screen.findByText("1.75 as fraction = 7/4"));
        expect(field.value).toBe("1.75 as fraction");
    });

    it("adds a percentage to an amount of money and names the currency", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "539€ + 21%" } });
        expect(sides()).toMatchObject({ answer: "€652.19", answerPill: "Euro" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(writeText).toHaveBeenCalledWith("652.19");

        fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
        expect(field.value).toBe("652.19 EUR");
        fireEvent.change(field, { target: { value: "539€ + $10" } });
        expect(card()).toBeNull();
    });

    it("names number bases and percentages", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "255 in hex" } });
        expect(sides()).toMatchObject({ answer: "0xFF", answerPill: "Hexadecimal" });
        fireEvent.change(field, { target: { value: "20 is what % of 200" } });
        expect(sides()).toMatchObject({ answer: "10%", answerPill: "Percentage" });
    });

    it("copies the answer on Ctrl+C when nothing in the field is selected", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "15% of 200" } });
        field.setSelectionRange(field.value.length, field.value.length);
        expect(fireEvent.keyDown(field, { key: "c", ctrlKey: true })).toBe(false);
        expect(writeText).toHaveBeenCalledWith("30");

        writeText.mockClear();
        field.setSelectionRange(0, 3);
        expect(fireEvent.keyDown(field, { key: "c", ctrlKey: true })).toBe(true);
        expect(writeText).not.toHaveBeenCalled();
    });

    it("leaves Tab and Enter to a half-typed command", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "/proj" } });
        expect(card()).toBeNull();
        expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(false);
        expect(await screen.findByRole("button", { name: /^Stop searching/ })).toBeTruthy();
        expect(field.value).toBe("");

        cleanup();
        const again = await openField();
        fireEvent.change(again, { target: { value: "/proj" } });
        fireEvent.keyDown(again, { key: "Enter" });
        expect(await screen.findByRole("button", { name: /^Stop searching/ })).toBeTruthy();
    });
});

describe("the calculator card's conversions, as Raycast's", () => {
    const RATES = { base: "EUR", date: "2026-11-27", rates: { EUR: 1, USD: 1.1, GBP: 0.85 } };

    beforeEach(() => forgetCurrencyRates());

    /** The panel's fetch, answering the rates route with `rates`. */
    function ratesAre(rates: unknown): ReturnType<typeof vi.fn> {
        const fetcher = vi.fn(async (url: RequestInfo | URL) =>
            String(url).includes("/api/search/rates")
                ? Response.json({ rates })
                : Response.json({ hits: [], resources: [] })
        );
        vi.stubGlobal("fetch", fetcher);
        return fetcher;
    }

    it("names both units, and Ctrl+Enter keeps the unit", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "5 km to mi" } });
        expect(sides()).toEqual({
            question: "5 km to mi",
            questionPill: "5 kilometers",
            answer: "3.106855961 mi",
            answerPill: "miles"
        });
        fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
        expect(field.value).toBe("3.106855961 mi");
    });

    it("asks for exchange rates only once money is typed, and says the day they are from", async () => {
        const fetcher = ratesAre(RATES);
        const field = await openField();
        fireEvent.change(field, { target: { value: "2 * 3" } });
        expect(fetcher.mock.calls.some(([url]) => String(url).includes("/api/search/rates"))).toBe(false);

        fireEvent.change(field, { target: { value: "100 eur in usd" } });
        await waitFor(() => expect(sides().answer).toBe("$110.00"));
        expect(sides()).toMatchObject({ questionPill: "100.00 euros", answerPill: "US Dollar, rates of Nov 27, 2026" });
        expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/api/search/rates"))).toHaveLength(1);
        fireEvent.keyDown(field, { key: "Enter" });
        expect(writeText).toHaveBeenCalledWith("110.00");
    });

    it("says the rate is missing rather than giving a wrong number, and offers nothing to copy", async () => {
        ratesAre(null);
        const field = await openField();
        fireEvent.change(field, { target: { value: "100 usd in gbp" } });
        await waitFor(() => expect(sides().answer).toBe("No rate"));
        expect(sides().answerPill).toBe("No USD -> GBP rate right now");
        expect(screen.queryByText("Copy Answer")).toBeNull();
        fireEvent.keyDown(field, { key: "Enter" });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(field.value).toBe("100 usd in gbp");
        expect(screen.queryByRole("group", { name: "Answer actions" })).toBeNull();
        expect(writeText).not.toHaveBeenCalled();
    });

    it("tells the time in a city, with the moment and zone on both sides, and Enter copies it", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "time in tokyo" } });
        const { answer, answerPill, questionPill } = sides();
        expect(answerPill).toMatch(/GMT\+9/);
        expect(questionPill).toMatch(/\d{1,2}:\d{2}/);
        fireEvent.keyDown(field, { key: "Enter" });
        expect(field.value).toBe("time in tokyo");
        expect(writeText).toHaveBeenCalledWith(answer);
    });

    it("counts a date from today", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "in 3 weeks" } });
        expect(sides().answerPill).toBe("in 21 days");
    });
});

describe("Quick AI on Tab, as Raycast's", () => {
    it("shows the hint in the field once something is typed, for an account with Polar, and no row", async () => {
        const field = await openField(["polar"]);
        expect(screen.queryByTestId("search-quick-ai-hint")).toBeNull();
        fireEvent.change(field, { target: { value: "what is a dns record" } });
        const hint = screen.getByTestId("search-quick-ai-hint");
        expect(hint.textContent).toContain("Quick AI");
        expect(screen.queryByRole("option", { name: /^Ask Polar/ })).toBeNull();
    });

    it("hides the hint without Polar, and while a command is being spelled out", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "what is a dns record" } });
        expect(screen.queryByTestId("search-quick-ai-hint")).toBeNull();
        cleanup();
        const again = await openField(["polar", "tasks"]);
        fireEvent.change(again, { target: { value: "/tas" } });
        expect(screen.queryByTestId("search-quick-ai-hint")).toBeNull();
    });

    it("opens Quick AI with what was typed on Tab, even over a calculator answer", async () => {
        const field = await openField(["polar"]);
        fireEvent.change(field, { target: { value: "2+2" } });
        expect(card()).toBeTruthy();
        expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(false);
        expect(field.value).toBe("");
        expect(await screen.findByRole("listbox", { name: "Polar's answer" })).toBeTruthy();
        expect(screen.queryByTestId("search-quick-ai-hint")).toBeNull();
    });

    it("opens Quick AI from a click on the hint", async () => {
        const field = await openField(["polar"]);
        fireEvent.change(field, { target: { value: "hello" } });
        fireEvent.click(screen.getByTestId("search-quick-ai-hint"));
        expect(await screen.findByRole("listbox", { name: "Polar's answer" })).toBeTruthy();
    });
});
