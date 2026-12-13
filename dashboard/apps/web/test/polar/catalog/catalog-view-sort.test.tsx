// @vitest-environment jsdom

/**
 * Sort is table-only: the choice a header makes narrows the server's order
 * while the table is on screen, but cards never asked to be sorted and must
 * not start asking just because a header was clicked earlier in the visit.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const searchMarketAction = vi.fn<(input: unknown) => Promise<{ items: MarketItem[]; nextCursor: string | null }>>();

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    searchMarketAction: (input: unknown) => searchMarketAction(input),
    marketFacetsAction: async () => null,
    listPicksAction: async () => [],
    openInChatAction: async () => null,
    addPickAction: async () => null,
    removePickAction: async () => null
}));

vi.mock("@/components/polar/model-market-filters", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/components/polar/model-market-filters")>();
    return { ...actual, FilterBar: () => null };
});

vi.mock("@/components/polar/model-market-grid", () => ({
    ModelGrid: () => <div data-testid="cards-view" />
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { MarketSection } = await import("@/components/polar/model-market");

function model(id: string, name: string, priceIn: number): MarketItem {
    return {
        id,
        source: "models.dev",
        modelId: id,
        maker: "Example Labs",
        name,
        description: "",
        inputs: ",text,",
        outputs: ",text,",
        kind: "text",
        contextTokens: 100_000,
        maxOutputTokens: null,
        maxInputTokens: null,
        priceIn,
        priceCachedIn: null,
        priceOut: null,
        tokensPerSec: null,
        speedSource: "",
        openWeights: false,
        uncensored: false,
        license: "",
        tags: "",
        score: null,
        scoreSource: "",
        hosts: "",
        paramsB: null,
        releasedAt: null,
        use: null,
        added: false,
        providers: 0
    } as unknown as MarketItem;
}

const ITEMS = [model("models.dev:a", "Model A", 1), model("models.dev:b", "Model B", 2)];

afterEach(() => {
    cleanup();
    searchMarketAction.mockReset();
    vi.unstubAllGlobals();
});

function lastSort() {
    const [input] = searchMarketAction.mock.calls.at(-1)!;
    return (input as { sort: unknown }).sort;
}

describe("sort is scoped to the table", () => {
    it("only sends a sort while the table is on screen", async () => {
        searchMarketAction.mockResolvedValue({ items: ITEMS, nextCursor: null });
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) })
        );

        render(<MarketSection scopes="instance" />, { wrapper: MessagesWrapper });

        await waitFor(() => expect(searchMarketAction).toHaveBeenCalled());
        expect(lastSort()).toBeNull();

        // Cards is the default view: it has no headers to sort by.
        expect(screen.getByTestId("cards-view")).not.toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        const priceHeader = await screen.findByRole("button", { name: "Input $/M" });

        fireEvent.click(priceHeader);
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "asc" }));

        // Back to cards: the sort chosen in the table must not follow it.
        fireEvent.click(screen.getByRole("button", { name: "Cards" }));
        await waitFor(() => expect(lastSort()).toBeNull());

        // Returning to the table picks the same column up again.
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "asc" }));
    });
});
