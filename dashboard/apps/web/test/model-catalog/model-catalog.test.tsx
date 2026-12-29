// @vitest-environment jsdom

/** The catalog draws cards with what each model says of itself, tabs and filters from the counts, and reports picks. */

import { MessagesWrapper } from "../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import type { MarketFacets } from "@/lib/marketplace/facets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_FILTERS } from "@/components/polar/model-market-filters";
import { ModelCatalog } from "@/components/model-catalog/model-catalog";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/db", () => ({ prisma: {} }));

afterEach(cleanup);

const model = {
    id: "models.dev:a",
    source: "models.dev",
    modelId: "example/model-a",
    maker: "Example Labs",
    name: "Model A",
    inputs: ",text,image,",
    outputs: ",text,",
    tags: ",tools,deprecated,",
    contextTokens: 200_000,
    priceIn: 1,
    priceOut: 2,
    releasedAt: null,
    added: false,
    providers: 3
} as unknown as MarketItem;

const facets = {
    total: 1,
    kinds: { text: 1, image: 0 },
    hosts: {},
    openWeights: 0,
    capabilities: { vision: 1, tools: 1, reasoning: 0 },
    free: 0,
    makers: [{ name: "Example Labs", count: 1 }],
    licenses: []
} as unknown as MarketFacets;

function draw(items: MarketItem[] | null) {
    const onFilters = vi.fn();
    const onView = vi.fn();
    render(
        <ModelCatalog
            filters={EMPTY_FILTERS}
            facets={facets}
            onFilters={onFilters}
            sort={null}
            onSort={vi.fn()}
            view="cards"
            onView={onView}
            items={items}
            hasMore={false}
            loadingMore={false}
            dimmed={false}
            empty={false}
            failed={false}
            table={null}
            onMore={vi.fn()}
            onOpen={vi.fn()}
            renderActions={() => <button type="button">Add</button>}
            renderSpeed={() => null}
        />,
        { wrapper: MessagesWrapper }
    );
    return { onFilters, onView };
}

describe("ModelCatalog", () => {
    it("draws a card with its capabilities, prices, providers and actions", () => {
        draw([model]);
        const card = screen.getByRole("listitem");
        for (const text of [
            "Vision",
            "Tools",
            "Long context",
            "Deprecated",
            "$1.00",
            "$2.00",
            "Available on 3 providers"
        ])
            expect(card.textContent).toContain(text);
        expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    });

    it("shows only the types and capabilities with models, and reports what is picked", () => {
        const { onFilters, onView } = draw([model]);
        expect(screen.queryByRole("button", { name: "Image" })).toBeNull();
        expect(screen.queryByRole("checkbox", { name: /Reasoning/ })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Text" }));
        expect(onFilters).toHaveBeenLastCalledWith({ kind: ["text"] });
        fireEvent.click(screen.getByRole("checkbox", { name: /Vision/ }));
        expect(onFilters).toHaveBeenLastCalledWith({ capability: ["vision"] });
        fireEvent.click(screen.getByRole("checkbox", { name: /Example Labs/ }));
        expect(onFilters).toHaveBeenLastCalledWith({ maker: ["Example Labs"] });
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        expect(onView).toHaveBeenCalledWith("table");
    });

    it("draws the frame at once, with skeletons only where the list goes", () => {
        draw(null);
        expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
        expect(screen.getByLabelText("Search models or makers")).toBeTruthy();
        expect(screen.queryByRole("listitem")).toBeNull();
    });
});
