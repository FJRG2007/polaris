// @vitest-environment jsdom

/** On a phone the filter menus live in a sheet behind one button, not above the list. */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EMPTY_FILTERS, FilterBar, type Filters } from "@/components/polar/model-market-filters";

vi.mock("@/components/polar/use-wide", () => ({ useWide: () => false }));

afterEach(cleanup);

function Bar() {
    const [filters, setFilters] = useState<Filters>({ ...EMPTY_FILTERS, kind: ["text"] });
    return <FilterBar filters={filters} facets={null} onChange={patch => setFilters(previous => ({ ...previous, ...patch }))} />;
}

describe("FilterBar on a phone", () => {
    it("keeps the menus out of the bar until the sheet opens", () => {
        render(<Bar />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button", { name: "Speed" })).toBeNull();
        expect(screen.getByLabelText("Search models or makers")).toBeTruthy();
        // The count of what is set rides on the button.
        fireEvent.click(screen.getByRole("button", { name: /Filters/ }));
        expect(screen.getByRole("button", { name: "Speed" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Show results" })).toBeTruthy();
    });
});
