// @vitest-environment jsdom
/**
 * BUG-0333: going back to a section of a telemetry project drew its list from a
 * skeleton every time. A list given a name keeps its first page and draws it
 * the moment it is opened again, then reads it again behind it.
 */

import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { forgetKeptPages, useCursorList } from "@/app/(app)/telemetry/use-cursor-list";

type Row = { id: string };

function reader(pages: Row[][]) {
    let call = 0;
    const calls: (string | null)[] = [];
    const read = async (cursor: string | null) => {
        calls.push(cursor);
        const items = pages[Math.min(call++, pages.length - 1)] ?? [];
        return { data: { items, next: null } };
    };
    return { read, calls };
}

afterEach(() => {
    cleanup();
    forgetKeptPages();
});

describe("a named list", () => {
    it("draws its last first page at once on the next visit, and swaps in the fresh one", async () => {
        const first = reader([[{ id: "a" }]]);
        const visit = renderHook(() => useCursorList<Row>(first.read, "p1", undefined, "test.list"));
        expect(visit.result.current.items).toBeNull();
        await waitFor(() => expect(visit.result.current.items).toEqual([{ id: "a" }]));
        visit.unmount();

        const second = reader([[{ id: "a" }, { id: "b" }]]);
        const again = renderHook(() => useCursorList<Row>(second.read, "p1", undefined, "test.list"));
        expect(again.result.current.items).toEqual([{ id: "a" }]);
        await waitFor(() => expect(again.result.current.items).toEqual([{ id: "a" }, { id: "b" }]));
        expect(second.calls).toEqual([null]);
    });

    it("keeps its rows through a reload instead of going back to a skeleton", async () => {
        const source = reader([[{ id: "a" }], [{ id: "c" }]]);
        const list = renderHook(() => useCursorList<Row>(source.read, "p1", undefined, "test.list"));
        await waitFor(() => expect(list.result.current.items).toEqual([{ id: "a" }]));
        act(() => list.result.current.reload());
        expect(list.result.current.items).toEqual([{ id: "a" }]);
        await waitFor(() => expect(list.result.current.items).toEqual([{ id: "c" }]));
    });

    it("does not lend one key's page to another", async () => {
        const source = reader([[{ id: "a" }]]);
        const visit = renderHook(() => useCursorList<Row>(source.read, "p1", undefined, "test.list"));
        await waitFor(() => expect(visit.result.current.items).toEqual([{ id: "a" }]));
        visit.unmount();
        const other = renderHook(() => useCursorList<Row>(reader([[]]).read, "p2", undefined, "test.list"));
        expect(other.result.current.items).toBeNull();
    });
});

describe("an unnamed list", () => {
    it("starts from nothing on every visit, as before", async () => {
        const source = reader([[{ id: "a" }]]);
        const visit = renderHook(() => useCursorList<Row>(source.read, "p1"));
        await waitFor(() => expect(visit.result.current.items).toEqual([{ id: "a" }]));
        visit.unmount();
        const again = renderHook(() => useCursorList<Row>(source.read, "p1"));
        expect(again.result.current.items).toBeNull();
    });
});
