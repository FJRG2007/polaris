// @vitest-environment jsdom

/**
 * The marketplace split in three: what the person's own providers serve, the
 * whole catalog, and what can be downloaded - with the search and the filters
 * that stay on screen while the list scrolls.
 */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { readyWhere } from "@/lib/marketplace/ready";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlacedFacets } from "@/lib/marketplace/facets";
import { ModelCatalog } from "@/components/model-catalog/model-catalog";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { marketSearchSchema, marketWhere, NOTHING } from "@/lib/marketplace/search";
import {
    activeCount,
    EMPTY_FILTERS,
    placeOf,
    type Filters
} from "@/components/polar/model-market-filters";

afterEach(cleanup);

const providers = {
    slugForPrefix: (prefix: string) => (prefix === "google" ? "google-ai" : null),
    prefixForSlug: (slug: string) => (slug === "google-ai" ? "google" : null),
    takesTypedModels: (slug: string) => slug !== "unreachable"
};

describe("readyWhere", () => {
    it("asks for the catalogs of the providers held, by the prefix each is under", () => {
        expect(readyWhere(["openai", "google-ai", "openrouter"], providers)).toEqual({
            modelId: { not: "" },
            OR: [
                { source: "models.dev", id: { startsWith: "models.dev:openai/" } },
                { source: "models.dev", id: { startsWith: "models.dev:google/" } },
                { source: "models.dev", id: { startsWith: "models.dev:google-ai/" } },
                { source: "openrouter" },
                { source: "models.dev", id: { startsWith: "models.dev:openrouter/" } }
            ]
        });
    });

    it("matches no row, never every row, with nothing held or nothing callable", () => {
        expect(readyWhere([], providers)).toBe(NOTHING);
        expect(readyWhere(["unreachable"], providers)).toBe(NOTHING);
        const asked = marketSearchSchema.parse({ ready: true });
        expect(marketWhere(asked)).toEqual({ AND: [NOTHING] });
    });
});

const part = (total: number, maker: string) => ({
    total,
    kinds: { text: total },
    hosts: {},
    openWeights: 0,
    capabilities: { vision: total },
    free: 0,
    makers: [{ name: maker, count: total }],
    licenses: []
});
const facets = {
    ...part(900, "Somebody Else"),
    install: part(40, "Publisher"),
    ready: part(12, "My Provider")
} as unknown as PlacedFacets;

function Screen({ start, empty = false }: { start?: Partial<Filters>; empty?: boolean }) {
    const [filters, setFilters] = useState<Filters>({ ...EMPTY_FILTERS, ...start });
    return (
        <>
            <output data-testid="place">{placeOf(filters)}</output>
            <output data-testid="filters">{JSON.stringify(filters)}</output>
            <ModelCatalog
                filters={filters}
                facets={facets}
                onFilters={(patch) => setFilters((previous) => ({ ...previous, ...patch }))}
                sort={null}
                onSort={vi.fn()}
                view="cards"
                onView={vi.fn()}
                items={[]}
                hasMore={false}
                loadingMore={false}
                dimmed={false}
                empty={empty}
                failed={false}
                table={null}
                onMore={vi.fn()}
                onOpen={vi.fn()}
                renderActions={() => null}
                renderSpeed={() => null}
            />
        </>
    );
}

const place = () => screen.getByTestId("place").textContent;

describe("the three parts of the catalog", () => {
    it("says how many models each holds and lists the providers of the one shown", () => {
        render(<Screen start={{ ready: true }} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("radio", { name: /Ready to use\s*12/ })).toBeTruthy();
        expect(screen.getByRole("radio", { name: /All models\s*900/ })).toBeTruthy();
        expect(screen.getByRole("checkbox", { name: /My Provider/ })).toBeTruthy();
        // A count is of what is on screen, never of the whole catalog.
        expect(screen.getByRole("checkbox", { name: /Vision\s*12/ })).toBeTruthy();
        expect(screen.queryByRole("checkbox", { name: /Somebody Else/ })).toBeNull();
        fireEvent.click(screen.getByRole("radio", { name: /All models/ }));
        expect(place()).toBe("all");
        expect(screen.getByRole("checkbox", { name: /Somebody Else/ })).toBeTruthy();
    });

    it("offers a size only for what is downloaded, and a price only for what is paid", () => {
        render(<Screen start={{ ready: true }} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button", { name: "Size" })).toBeNull();
        expect(screen.getByRole("button", { name: "Price" })).toBeTruthy();
        fireEvent.click(screen.getByRole("radio", { name: /To install/ }));
        expect(place()).toBe("install");
        expect(screen.getByRole("button", { name: "Size" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Price" })).toBeNull();
    });

    it("stays in the same part when every filter is cleared", () => {
        render(<Screen start={{ ready: true, openWeights: true }} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
        expect(place()).toBe("ready");
        expect(screen.getByTestId("filters").textContent).toContain('"openWeights":false');
    });

    it("clears where a model runs when an old link set it, and says it was set", () => {
        expect(activeCount({ ...EMPTY_FILTERS, runsOn: ["cloud"] })).toBe(1);
        expect(activeCount({ ...EMPTY_FILTERS, runsOn: ["computer", "server"] })).toBe(0);
        render(<Screen start={{ runsOn: ["cloud"] }} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
        expect(screen.getByTestId("filters").textContent).toContain('"runsOn":[]');
    });

    it("leads somebody with no provider to connect one, or to the whole catalog", () => {
        render(<Screen start={{ ready: true }} empty />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("link", { name: "Connect a provider" }).getAttribute("href")).toBe(
            "/polar/settings/providers"
        );
        fireEvent.click(screen.getByRole("button", { name: "See all models" }));
        expect(place()).toBe("all");
    });
});
