// @vitest-environment jsdom

/**
 * A folder's layout is chosen from its first listing and held while that
 * folder stays open: an upload landing file by file, or a delete, does not
 * flip it between the photo layout and the list.
 */

import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useSettledPerFolder } from "@/app/(app)/drive/use-settled-per-folder";

interface Props {
    key: string;
    entries: unknown;
    loading: boolean;
    value: boolean;
}

function render(initial: Props) {
    return renderHook(
        ({ key, entries, loading, value }: Props) =>
            useSettledPerFolder(key, entries, loading, value),
        { initialProps: initial }
    );
}

describe("useSettledPerFolder", () => {
    it("holds the value of the folder's first listing while files arrive", () => {
        const empty: unknown[] = [];
        const hook = render({ key: "a", entries: empty, loading: false, value: false });
        hook.rerender({ key: "a", entries: [], loading: false, value: false });
        hook.rerender({ key: "a", entries: ["pic"], loading: false, value: true });
        expect(hook.result.current).toBe(false);
        hook.rerender({ key: "a", entries: ["pic", "doc"], loading: false, value: false });
        expect(hook.result.current).toBe(false);
    });

    it("follows the folder's listing, not the last folder's, after navigating", () => {
        const before = ["doc"];
        const hook = render({ key: "a", entries: before, loading: false, value: false });
        hook.rerender({ key: "a", entries: ["doc", "x"], loading: false, value: false });
        hook.rerender({ key: "b", entries: before, loading: false, value: false });
        hook.rerender({ key: "b", entries: before, loading: true, value: false });
        hook.rerender({ key: "b", entries: ["pic"], loading: false, value: true });
        expect(hook.result.current).toBe(true);
        hook.rerender({ key: "b", entries: ["pic", "doc"], loading: false, value: false });
        expect(hook.result.current).toBe(true);
    });

    it("takes a cached listing as the folder's first", () => {
        const before = ["doc"];
        const hook = render({ key: "a", entries: before, loading: false, value: false });
        hook.rerender({ key: "b", entries: before, loading: false, value: false });
        hook.rerender({ key: "b", entries: ["pic"], loading: false, value: true });
        hook.rerender({ key: "b", entries: ["pic", "doc"], loading: false, value: false });
        expect(hook.result.current).toBe(true);
    });

    it("settles on a listing equal to the last folder's once it was fetched", () => {
        const empty: unknown[] = [];
        const hook = render({ key: "a", entries: empty, loading: false, value: false });
        hook.rerender({ key: "b", entries: empty, loading: false, value: false });
        hook.rerender({ key: "b", entries: empty, loading: true, value: false });
        hook.rerender({ key: "b", entries: empty, loading: false, value: false });
        hook.rerender({ key: "b", entries: ["pic"], loading: false, value: true });
        expect(hook.result.current).toBe(false);
    });
});
