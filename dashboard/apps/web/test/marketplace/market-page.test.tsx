// @vitest-environment jsdom

/**
 * The marketplace page's pieces: the filter bar sets, shows and clears what
 * is narrowed; the grid asks for the next page when the end comes into view.
 */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelGrid } from "@/components/polar/model-market-grid";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { EMPTY_FILTERS, FilterBar, type Filters } from "@/components/polar/model-market-filters";

vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    searchScopesAction: vi.fn(),
    marketFacetsAction: vi.fn()
}));

afterEach(cleanup);

function Bar({ start }: { start?: Partial<Filters> }) {
    const [filters, setFilters] = useState<Filters>({ ...EMPTY_FILTERS, ...start });
    return <FilterBar filters={filters} facets={null} onChange={patch => setFilters(previous => ({ ...previous, ...patch }))} />;
}

describe("FilterBar", () => {
    it("shows each active filter as a chip that removes only itself", () => {
        render(<Bar start={{ kind: ["text", "image"], openWeights: true }} />, { wrapper: MessagesWrapper });
        const chips = screen.getByRole("group", { name: "Active filters" });
        expect(within(chips).getByText("Type: Text")).toBeTruthy();
        expect(within(chips).getByText("Type: Image")).toBeTruthy();
        fireEvent.click(within(chips).getByRole("button", { name: "Remove filter Type: Text" }));
        expect(within(chips).queryByText("Type: Text")).toBeNull();
        expect(within(chips).getByText("Type: Image")).toBeTruthy();
        expect(within(chips).getByText("Open weights")).toBeTruthy();
    });

    it("clears every filter at once but keeps what was typed", () => {
        render(<Bar start={{ q: "llama", host: ["bedrock"], maxPriceIn: 1, minContext: 128000 }} />, { wrapper: MessagesWrapper });
        expect((screen.getByLabelText("Search models or makers") as HTMLInputElement).value).toBe("llama");
        expect(screen.getByText("Price: Up to $1 per 1M")).toBeTruthy();
        expect(screen.getByText("Context: 128K+ tokens")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
        expect(screen.queryByRole("group", { name: "Active filters" })).toBeNull();
        expect((screen.getByLabelText("Search models or makers") as HTMLInputElement).value).toBe("llama");
    });

    it("toggles the flags", () => {
        render(<Bar />, { wrapper: MessagesWrapper });
        const flag = screen.getByRole("button", { name: "Open weights" });
        expect(flag.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(flag);
        expect(screen.getByRole("button", { name: "Open weights", pressed: true })).toBeTruthy();
    });
});

describe("ModelGrid", () => {
    const items = Array.from({ length: 6 }, (_, at) => ({ id: `m${at}` }));
    const observers: { callback: IntersectionObserverCallback }[] = [];

    function watch() {
        observers.length = 0;
        vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) {
                observers.push({ callback });
            }
            observe() {}
            disconnect() {}
        });
    }

    it("draws the cards and asks for the next page when the end shows", () => {
        watch();
        const onMore = vi.fn();
        render(<ModelGrid items={items} hasMore loading={false} dimmed={false} onMore={onMore} renderCard={item => <p>{item.id}</p>} />);
        expect(screen.getByText("m0")).toBeTruthy();
        act(() => observers.at(-1)?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
        expect(onMore).toHaveBeenCalledTimes(1);
    });

    it("does not watch the end once there is nothing more or a page is on its way", () => {
        watch();
        const onMore = vi.fn();
        const { rerender } = render(<ModelGrid items={items} hasMore={false} loading={false} dimmed={false} onMore={onMore} renderCard={item => <p>{item.id}</p>} />);
        expect(observers).toHaveLength(0);
        rerender(<ModelGrid items={items} hasMore loading dimmed={false} onMore={onMore} renderCard={item => <p>{item.id}</p>} />);
        expect(observers).toHaveLength(0);
        expect(document.querySelectorAll("[aria-hidden]").length).toBeGreaterThan(0);
    });
});
