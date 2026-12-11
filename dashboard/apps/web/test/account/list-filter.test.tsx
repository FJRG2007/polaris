// @vitest-environment jsdom

/**
 * The search over an account list held in full: instant, ranked by the shared
 * matcher, offered only once a list is long enough, and saying so when nothing
 * matches.
 */

import { MessagesWrapper } from "../setup/i18n";
import { ListFilter, ListFilterEmpty, LIST_FILTER_FROM, useListFilter } from "@/components/list-filter";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);

interface Row {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
}
const FIELDS = [{ text: (row: Row) => row.name, weight: 3 }, { text: (row: Row) => row.slug }];
const rows = (count: number): Row[] =>
    Array.from({ length: count }, (_, at) => ({ id: `r${at}`, name: `Example Team ${at}`, slug: `team-${at}` }));

function Harness({ items }: { items: readonly Row[] }) {
    const filter = useListFilter(items, FIELDS);
    return (
        <div>
            {filter.offered && <ListFilter value={filter.query} onChange={filter.setQuery} />}
            {filter.shown.length === 0 ? (
                <ListFilterEmpty query={filter.term} />
            ) : (
                <ul>
                    {filter.shown.map((row) => (
                        <li key={row.id}>{row.name}</li>
                    ))}
                </ul>
            )}
        </div>
    );
}

describe("the account list filter", () => {
    it("is not offered on a short list", () => {
        render(<Harness items={rows(LIST_FILTER_FROM - 1)} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("searchbox")).toBeNull();
        expect(screen.getAllByRole("listitem")).toHaveLength(LIST_FILTER_FROM - 1);
    });

    it("narrows a long list as the reader types, by any field", () => {
        render(<Harness items={rows(12)} />, { wrapper: MessagesWrapper });
        const box = screen.getByRole("searchbox", { name: "Search this list" });
        fireEvent.change(box, { target: { value: "team-11" } });
        expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Example Team 11"]);
        fireEvent.change(box, { target: { value: "  " } });
        expect(screen.getAllByRole("listitem")).toHaveLength(12);
    });

    it("says when nothing matches, and keeps the box to change the words", () => {
        render(<Harness items={rows(8)} />, { wrapper: MessagesWrapper });
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzzz" } });
        expect(screen.queryByRole("listitem")).toBeNull();
        expect(screen.getByText('Nothing matches "zzzz".')).toBeTruthy();
        expect(screen.getByRole("searchbox")).toBeTruthy();
    });
});
