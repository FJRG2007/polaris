// @vitest-environment jsdom
/**
 * A page with a sidebar of its own hands the top bar's menu button what opening
 * it means, and takes it back when it leaves or stops needing it.
 */

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { usePageNavDrawer, usePageNavOpener } from "@/components/page-nav-drawer";

describe("the top bar's menu button for a page's own sidebar", () => {
    it("opens what the page registered, and nothing once it leaves", () => {
        const open = vi.fn();
        const page = renderHook(({ fn }) => usePageNavDrawer(fn), { initialProps: { fn: open as (() => void) | null } });
        const bar = renderHook(() => usePageNavOpener());
        bar.result.current?.();
        expect(open).toHaveBeenCalledOnce();
        page.unmount();
        bar.rerender();
        expect(bar.result.current).toBeNull();
    });

    it("gives the button back to the app's rail when the page passes null", () => {
        const open = vi.fn();
        const page = renderHook(({ fn }) => usePageNavDrawer(fn), { initialProps: { fn: open as (() => void) | null } });
        const bar = renderHook(() => usePageNavOpener());
        expect(bar.result.current).toBe(open);
        page.rerender({ fn: null });
        bar.rerender();
        expect(bar.result.current).toBeNull();
    });
});
