// @vitest-environment jsdom

/**
 * The marketplace page's filters: the rail sets, the bar, shows and clears what is
 * narrowed. (The table's paging is covered with the table.)
 */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
    EMPTY_FILTERS,
    FilterBar,
    FilterRail,
    type Filters
} from "@/components/polar/model-market-filters";

vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    searchScopesAction: vi.fn(),
    marketFacetsAction: vi.fn()
}));

afterEach(cleanup);

function Bar({ start }: { start?: Partial<Filters> }) {
    const [filters, setFilters] = useState<Filters>({ ...EMPTY_FILTERS, ...start });
    const onChange = (patch: Partial<Filters>) =>
        setFilters((previous) => ({ ...previous, ...patch }));
    return (
        <>
            <FilterRail filters={filters} facets={null} onChange={onChange} />
            <FilterBar filters={filters} facets={null} onChange={onChange} />
        </>
    );
}

describe("FilterBar", () => {
    it("shows each active filter as a chip that removes only itself", () => {
        render(<Bar start={{ kind: ["text", "image"], openWeights: true }} />, {
            wrapper: MessagesWrapper
        });
        const chips = screen.getByRole("group", { name: "Active filters" });
        expect(within(chips).getByText("Type: Text")).toBeTruthy();
        expect(within(chips).getByText("Type: Image")).toBeTruthy();
        fireEvent.click(within(chips).getByRole("button", { name: "Remove filter Type: Text" }));
        expect(within(chips).queryByText("Type: Text")).toBeNull();
        expect(within(chips).getByText("Type: Image")).toBeTruthy();
        expect(within(chips).getByText("Open weights")).toBeTruthy();
    });

    it("clears every filter at once but keeps what was typed", () => {
        render(
            <Bar start={{ q: "llama", host: ["bedrock"], maxPriceIn: 1, minContext: 128000 }} />,
            { wrapper: MessagesWrapper }
        );
        expect((screen.getByLabelText("Search models or makers") as HTMLInputElement).value).toBe(
            "llama"
        );
        expect(screen.getByText("Price: Up to $1 per 1M")).toBeTruthy();
        expect(screen.getByText("Context: 128K+ tokens")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
        expect(screen.queryByRole("group", { name: "Active filters" })).toBeNull();
        expect((screen.getByLabelText("Search models or makers") as HTMLInputElement).value).toBe(
            "llama"
        );
    });

    it("toggles the flags", () => {
        render(<Bar />, { wrapper: MessagesWrapper });
        const flag = screen.getByRole("button", { name: "Open weights" });
        expect(flag.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(flag);
        expect(screen.getByRole("button", { name: "Open weights", pressed: true })).toBeTruthy();
    });
});
