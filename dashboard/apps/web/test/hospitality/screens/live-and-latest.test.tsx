// @vitest-environment jsdom
/** A screen never keeps an older read over a newer one, nor misses what changed while the live channel was down. */

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLatest } from "@polaris-app/hospitality/src/screens/latest";
import { useHospitalityLive } from "@polaris-app/hospitality/src/screens/live-client";

class Source {
    static CLOSED = 2;
    static all: Source[] = [];
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
        Source.all.push(this);
    }
    close() {}
}

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Source.all = [];
});

describe("reads of a screen", () => {
    it("drops an answer that arrives after a newer read was asked", async () => {
        const { result } = renderHook(() => useLatest());
        let older!: (value: string) => void;
        const shown: string[] = [];
        void result.current(new Promise<string>((resolve) => (older = resolve))).then((v) => shown.push(v));
        await result.current(Promise.resolve("new")).then((v) => shown.push(v));
        older("old");
        await Promise.resolve();
        await Promise.resolve();
        expect(shown).toEqual(["new"]);
    });

    it("opens the channel again when the server refused it, and reads once it is back", () => {
        vi.useFakeTimers();
        vi.stubGlobal("EventSource", Source);
        const reload = vi.fn();
        renderHook(() => useHospitalityLive("v", reload));
        const first = Source.all[0]!;
        first.onopen!();
        expect(reload).not.toHaveBeenCalled();
        first.readyState = Source.CLOSED;
        first.onerror!();
        vi.advanceTimersByTime(3_000);
        expect(Source.all).toHaveLength(2);
        Source.all[1]!.onopen!();
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
