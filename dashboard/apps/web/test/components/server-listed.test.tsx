// @vitest-environment jsdom

/**
 * `useServerListed` asks once typing pauses, drops an answer for a value that has
 * since changed, and reads a failed ask as "not listed".
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useServerListed, type ServerListed } from "@/components/already-listed";

afterEach(() => vi.useRealTimers());

describe("useServerListed", () => {
    it("asks after a pause, once, and only for the latest value", async () => {
        vi.useFakeTimers();
        const answers = new Map<string, (value: ServerListed | null) => void>();
        const ask = vi.fn(
            (key: string) =>
                new Promise<ServerListed | null>((resolve) => answers.set(key, resolve))
        );
        const { result, rerender } = renderHook(
            ({ key }) => useServerListed(key, () => ask(key ?? "")),
            {
                initialProps: { key: "a" as string | null }
            }
        );
        rerender({ key: "ab" });
        await act(async () => vi.advanceTimersByTime(400));
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith("ab");
        rerender({ key: "abc" });
        await act(async () => vi.advanceTimersByTime(400));
        // The older answer arrives late and is not shown.
        await act(async () => answers.get("ab")!({ id: "fixture-1", name: "Old" }));
        expect(result.current).toBeNull();
        await act(async () => answers.get("abc")!({ id: "fixture-2", name: "Current" }));
        expect(result.current).toEqual({ id: "fixture-2", name: "Current" });
        rerender({ key: null });
        expect(result.current).toBeNull();
    });

    it("reads a failed ask as not listed", async () => {
        vi.useFakeTimers();
        const { result } = renderHook(() =>
            useServerListed("x", () => {
                throw new Error("offline");
            })
        );
        await act(async () => vi.advanceTimersByTime(400));
        expect(result.current).toBeNull();
    });
});
