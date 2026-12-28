// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const asked: { cursor: string | null; query: string }[] = [];

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    devicePageAction: async (ask: { cursor: string | null; query: string }) => {
        asked.push(ask);
        return {
            page: {
                items: [{ id: ask.cursor ?? "first" }],
                next: ask.cursor ? null : "g:0:",
                tab: "unassigned"
            }
        };
    }
}));

const { useDevicePages } = await import(
    "@polaris-app/places/src/screens/devices/use-device-pages"
);

describe("the devices screen's pages", () => {
    it("reads the first page once, then the next by its cursor", async () => {
        const read: string[] = [];
        const ask = {
            tab: null,
            kinds: [],
            typed: false,
            query: "",
            accountId: null
        };
        const { result, rerender } = renderHook(
            (tab: string | null) => {
                const pages = useDevicePages({
                    ask: { ...ask, tab },
                    cacheKey: "k",
                    ready: true
                });
                pages.onRead.current = (page) =>
                    read.push(`${page.mode}:${page.items[0]!.id}`);
                return pages;
            },
            { initialProps: null as string | null }
        );
        await waitFor(() => expect(result.current.more).toBe(true));
        // The screen takes up the tab the server opened: the same list.
        rerender(result.current.tab);
        await act(async () => result.current.loadMore());
        await waitFor(() => expect(result.current.more).toBe(false));
        expect(asked.map((one) => one.cursor)).toEqual([null, "g:0:"]);
        expect(read).toEqual(["replace:first", "append:g:0:"]);
    });
});
