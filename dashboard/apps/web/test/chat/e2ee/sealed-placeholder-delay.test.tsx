// @vitest-environment jsdom
/** A sealed row that opens within a moment never flashes a placeholder. */

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLACEHOLDER_DELAY_MS, useAfter } from "@/app/(app)/chat/use-after";

describe("the sealed placeholder's delay", () => {
    afterEach(() => vi.useRealTimers());

    it("is due only once something has waited, and starts over when it stops", () => {
        vi.useFakeTimers();
        const { result, rerender } = renderHook(({ pending }) => useAfter(pending), { initialProps: { pending: true } });
        act(() => void vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS - 1));
        expect(result.current).toBe(false);
        act(() => void vi.advanceTimersByTime(1));
        expect(result.current).toBe(true);
        rerender({ pending: false });
        expect(result.current).toBe(false);
        rerender({ pending: true });
        expect(result.current).toBe(false);
    });
});
