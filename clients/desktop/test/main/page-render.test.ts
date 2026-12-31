import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RENDER_CHECK_SCRIPT, TRAIL_COOKIE, watchPageRender } from "@/main/page-render";

const ORIGIN = "https://polaris.fixture.test";

function fakeContents() {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const contents = {
        url: `${ORIGIN}/router/networks/abc/guests`,
        found: "raw" as string,
        on: (event: string, listener: (...args: never[]) => void) => void listeners.set(event, listener as never),
        getURL: () => contents.url,
        isDestroyed: () => false,
        executeJavaScript: vi.fn(async () => contents.found),
        reload: vi.fn(),
        reloadIgnoringCache: vi.fn(),
        session: { cookies: { remove: vi.fn(async () => undefined) } },
        emit: (event: string, ...args: unknown[]) => listeners.get(event)?.(...args)
    };
    watchPageRender(contents, () => ORIGIN, () => Date.now());
    return contents;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a window on a page that did not render", () => {
    it("loads a raw page again, past the cache, with the redirect trail forgotten", async () => {
        const contents = fakeContents();
        contents.emit("did-finish-load");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(contents.session.cookies.remove).toHaveBeenCalledWith(contents.url, TRAIL_COOKIE);
        expect(contents.reloadIgnoringCache).toHaveBeenCalledTimes(1);
        // Still raw: the next try waits longer.
        contents.emit("did-finish-load");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(contents.reloadIgnoringCache).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(contents.reloadIgnoringCache).toHaveBeenCalledTimes(2);
    });

    it("leaves a whole page, a page with unsaved work and another origin alone", async () => {
        const contents = fakeContents();
        for (const found of ["whole", "busy"]) {
            contents.found = found;
            contents.emit("did-finish-load");
            await vi.advanceTimersByTimeAsync(120_000);
        }
        contents.found = "raw";
        contents.url = "https://provider.fixture.test/login";
        contents.emit("did-finish-load");
        await vi.advanceTimersByTimeAsync(120_000);
        expect(contents.reloadIgnoringCache).not.toHaveBeenCalled();
    });

    it("gets off the redirect-loop page once, then leaves it to be read", async () => {
        const contents = fakeContents();
        contents.emit("did-navigate", {}, contents.url, 508);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(contents.reload).toHaveBeenCalledTimes(1);
        contents.emit("did-navigate", {}, contents.url, 508);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(contents.reload).toHaveBeenCalledTimes(1);
        // "Try again" still works: the trail went with each loop page.
        expect(contents.session.cookies.remove.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
});

describe("the check asked of the page", () => {
    function ask(page: { rules: number; css?: boolean; status?: number; safe?: boolean; }): Promise<unknown> {
        return runInNewContext(RENDER_CHECK_SCRIPT, {
            window: { polarisMoveCheck: { safe: () => page.safe ?? true } },
            document: {
                querySelectorAll: () => [{ href: `${ORIGIN}/_next/static/css/a.css`, sheet: { cssRules: { length: page.rules } } }]
            },
            performance: {
                getEntriesByType: () => [{ name: `${ORIGIN}/_next/static/chunks/a.js`, responseStatus: page.status ?? 200 }]
            },
            fetch: async () => ({ ok: page.css === true, headers: { get: () => (page.css ? "text/css" : "text/html") } })
        }) as Promise<unknown>;
    }

    it("tells a missing stylesheet or script from a whole page", async () => {
        expect(await ask({ rules: 8 })).toBe("whole");
        expect(await ask({ rules: 0, css: true })).toBe("whole");
        expect(await ask({ rules: 0 })).toBe("raw");
        expect(await ask({ rules: 8, status: 404 })).toBe("raw");
        expect(await ask({ rules: 0, safe: false })).toBe("busy");
    });
});
