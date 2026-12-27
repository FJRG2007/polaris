// @vitest-environment jsdom

/**
 * A deleted row leaves at once, comes back to its own place on a refusal, and one
 * delete never holds up or undoes another.
 */

import { MessagesWrapper } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { createDepartures, useOptimisticRemove } from "@polaris/ui";

interface Row {
    readonly id: string;
}

const ROWS: readonly Row[] = [{ id: "a" }, { id: "b" }, { id: "c" }];

/** An answer the test hands out when it chooses. */
function held() {
    let answer: (result: unknown) => void = () => undefined;
    const action = vi.fn(
        () =>
            new Promise<unknown>((resolve) => {
                answer = resolve;
            })
    );
    return { action, answer: (result: unknown) => answer(result) };
}

function mount(rows: readonly Row[] = ROWS) {
    return renderHook(
        ({ list }: { list: readonly Row[] }) => useOptimisticRemove(list, (row) => row.id),
        { initialProps: { list: rows }, wrapper: MessagesWrapper }
    );
}

const ids = (rows: readonly Row[]) => rows.map((row) => row.id);

describe("useOptimisticRemove", () => {
    it("hides the row before the server answers and keeps it hidden", async () => {
        const { action, answer } = held();
        const onRemoved = vi.fn();
        const { result, rerender } = mount();

        await act(async () => void result.current.remove("b", action, { onRemoved }));
        expect(ids(result.current.items)).toEqual(["a", "c"]);

        await act(async () => answer({}));
        expect(ids(result.current.items)).toEqual(["a", "c"]);
        expect(onRemoved).toHaveBeenCalled();

        // The same key added again, once the list has let go of it, shows.
        await act(async () => rerender({ list: [{ id: "a" }, { id: "c" }] }));
        await act(async () => rerender({ list: ROWS }));
        expect(ids(result.current.items)).toEqual(["a", "b", "c"]);
    });

    it("puts a refused row back where it was, without undoing another delete", async () => {
        const first = held();
        const second = held();
        const onRefused = vi.fn();
        const { result } = mount();

        await act(async () => void result.current.remove("b", first.action, { onRefused }));
        await act(async () => void result.current.remove("c", second.action));
        expect(ids(result.current.items)).toEqual(["a"]);

        await act(async () => second.answer({}));
        await act(async () => first.answer({ error: "Not yours" }));
        expect(ids(result.current.items)).toEqual(["a", "b"]);
        expect(onRefused).toHaveBeenCalledWith("Not yours");
    });

    it("restores only what a half-done bulk delete kept, and treats a throw as a refusal", async () => {
        const { result } = mount();

        await act(async () => {
            await result.current.remove(["a", "b"], async () => ({ left: ["b"] }), {
                kept: (answer) => (answer as { left: string[] }).left
            });
        });
        expect(ids(result.current.items)).toEqual(["b", "c"]);

        await act(async () => {
            await result.current.remove("c", () => Promise.reject(new Error("offline")), {
                onRefused: () => undefined
            });
        });
        expect(ids(result.current.items)).toEqual(["b", "c"]);
    });

    it("keeps a sensitive row on screen, marked, until the answer", async () => {
        const { action, answer } = held();
        const { result } = mount();

        await act(async () => void result.current.remove("a", action, { keep: true }));
        expect(ids(result.current.items)).toEqual(["a", "b", "c"]);
        expect(result.current.isRemoving("a")).toBe(true);

        await act(async () => answer({}));
        expect(result.current.isRemoving("a")).toBe(false);
    });
});

describe("createDepartures", () => {
    it("leaves the key out until the server refuses", async () => {
        const departures = createDepartures();
        const { action, answer } = held();
        const { result } = renderHook(() => departures.useLeaving());

        let said: Promise<string | null> | undefined;
        await act(async () => void (said = departures.leave("a", action)));
        expect(result.current.has("a")).toBe(true);

        await act(async () => answer({ error: "Kept" }));
        expect(result.current.has("a")).toBe(false);
        expect(await said).toBe("Kept");
    });
});
