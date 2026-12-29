import { afterEach, describe, expect, it, vi } from "vitest";
import { anySignal, timeoutSignal } from "../src/abort-signals";

/** A runtime without `AbortSignal.any` or `timeout`, as an old Android WebView. */
function withoutNative() {
    const statics = AbortSignal as unknown as Record<string, unknown>;
    const any = statics.any;
    const timeout = statics.timeout;
    statics.any = undefined;
    statics.timeout = undefined;
    return () => {
        statics.any = any;
        statics.timeout = timeout;
    };
}

let restore: (() => void) | null = null;
afterEach(() => {
    restore?.();
    restore = null;
    vi.useRealTimers();
});

describe("anySignal where the runtime lacks AbortSignal.any", () => {
    it("aborts with the first signal's reason, once", () => {
        restore = withoutNative();
        const first = new AbortController();
        const second = new AbortController();
        const both = anySignal([first.signal, second.signal]);
        expect(both.aborted).toBe(false);
        second.abort("second");
        first.abort("first");
        expect(both.aborted).toBe(true);
        expect(both.reason).toBe("second");
    });

    it("starts aborted when one already is", () => {
        restore = withoutNative();
        const done = new AbortController();
        done.abort("gone");
        const both = anySignal([new AbortController().signal, done.signal]);
        expect(both.aborted).toBe(true);
        expect(both.reason).toBe("gone");
    });

    it("times out with a TimeoutError", () => {
        restore = withoutNative();
        vi.useFakeTimers();
        const signal = timeoutSignal(1000);
        vi.advanceTimersByTime(999);
        expect(signal.aborted).toBe(false);
        vi.advanceTimersByTime(1);
        expect((signal.reason as DOMException).name).toBe("TimeoutError");
    });
});

describe("anySignal where the runtime has it", () => {
    it("is the runtime's own", () => {
        const first = new AbortController();
        const both = anySignal([first.signal]);
        first.abort("x");
        expect(both.reason).toBe("x");
    });
});
