import { anySignal } from "@/lib/any-signal";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("one signal for several, where the browser has no AbortSignal.any", () => {
    afterEach(() => vi.unstubAllGlobals());

    const withoutAny = () => {
        class OldAbortSignal {}
        vi.stubGlobal("AbortSignal", Object.assign(OldAbortSignal, { any: undefined }));
    };

    it("aborts when any of them does, with that one's reason, and lets go of the others", () => {
        const first = new AbortController();
        const second = new AbortController();
        const removed = vi.spyOn(first.signal, "removeEventListener");
        withoutAny();
        const signal = anySignal([first.signal, second.signal]);
        expect(signal.aborted).toBe(false);
        second.abort("gone");
        expect(signal.aborted).toBe(true);
        expect(signal.reason).toBe("gone");
        expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
    });

    it("is aborted at once when one of them already is", () => {
        const done = new AbortController();
        done.abort("earlier");
        withoutAny();
        const signal = anySignal([new AbortController().signal, done.signal]);
        expect(signal.aborted).toBe(true);
        expect(signal.reason).toBe("earlier");
    });
});
