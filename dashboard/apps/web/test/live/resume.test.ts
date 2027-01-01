// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeEventSource {
    static opened: FakeEventSource[] = [];
    readyState = 1;
    closed = false;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(readonly url: string) {
        FakeEventSource.opened.push(this);
    }

    addEventListener(): void {}

    close(): void {
        this.closed = true;
    }
}

let visibility: DocumentVisibilityState = "visible";

function setVisibility(state: DocumentVisibilityState): void {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    FakeEventSource.opened = [];
    vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a page coming back from sleep", () => {
    it("counts a real sleep, a restored page and a network coming back, not a glance away", async () => {
        const { onResume, RESUME_AFTER_MS } = await import("@/lib/live/resume");
        const resumed = vi.fn();
        const stop = onResume(resumed);

        setVisibility("hidden");
        vi.advanceTimersByTime(RESUME_AFTER_MS - 1000);
        setVisibility("visible");
        expect(resumed).not.toHaveBeenCalled();

        setVisibility("hidden");
        vi.advanceTimersByTime(RESUME_AFTER_MS);
        setVisibility("visible");
        expect(resumed).toHaveBeenCalledTimes(1);

        const restored = new Event("pageshow") as PageTransitionEvent;
        Object.defineProperty(restored, "persisted", { value: true });
        window.dispatchEvent(restored);
        window.dispatchEvent(new Event("online"));
        expect(resumed).toHaveBeenCalledTimes(3);

        stop();
        window.dispatchEvent(new Event("online"));
        expect(resumed).toHaveBeenCalledTimes(3);
    });

    it("opens the shared connection again, so every feed hears it open and catches up", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const { RESUME_AFTER_MS } = await import("@/lib/live/resume");
        const chat = openFeed("/api/chat/stream");
        const opened = vi.fn();
        chat.onopen = opened;
        vi.advanceTimersByTime(0);
        expect(FakeEventSource.opened).toHaveLength(1);

        setVisibility("hidden");
        vi.advanceTimersByTime(RESUME_AFTER_MS);
        setVisibility("visible");

        const [slept, fresh] = FakeEventSource.opened;
        expect(slept!.closed).toBe(true);
        expect(fresh).toBeDefined();
        fresh!.onopen?.();
        expect(opened).toHaveBeenCalledTimes(1);
        chat.close();
        vi.advanceTimersByTime(0);
    });

    it("leaves nothing open when nobody follows a feed", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const chat = openFeed("/api/chat/stream");
        vi.advanceTimersByTime(0);
        chat.close();
        vi.advanceTimersByTime(0);
        window.dispatchEvent(new Event("online"));
        expect(FakeEventSource.opened).toHaveLength(1);
    });
});
