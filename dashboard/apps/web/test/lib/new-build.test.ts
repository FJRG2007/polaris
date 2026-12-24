/**
 * Noticing an update under an open tab.
 *
 * The rules worth pinning: a build with no stamp never announces anything (a
 * source build would otherwise claim an update on every poll), a check that
 * cannot reach the server is not evidence of one, and once a tab has seen a new
 * build it stays seen - a later answer from the container still serving the old
 * one must not take the banner away again. And the reverse of that rollover: a
 * tab already on the new build that reaches the old container is not "updated",
 * and one odd answer is confirmed before it is believed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Long enough to cover the confirmation wait. */
const CONFIRM = 21_000;

function sessionStorageStub() {
    const held = new Map<string, string>();
    return {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value)
    };
}

/** Run a check through the confirmation wait. */
async function settle<T>(pending: Promise<T>): Promise<T> {
    await vi.advanceTimersByTimeAsync(CONFIRM);
    return pending;
}

/** Fresh module per test: the store is deliberately module-level, so the tab it
 *  stands for is one page load. */
async function load() {
    vi.resetModules();
    return import("@/lib/new-build");
}

function answering(...builds: (string | null)[]) {
    let call = 0;
    return vi.fn(async () => ({
        ok: true,
        json: async () => ({ build: builds[Math.min(call++, builds.length - 1)] })
    })) as unknown as typeof fetch;
}

describe("the tab noticing that the deployment moved", () => {
    beforeEach(() => {
        vi.unstubAllGlobals();
        vi.useFakeTimers();
        vi.stubGlobal("window", { sessionStorage: sessionStorageStub() });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("says nothing when the served build carries no stamp", async () => {
        const store = await load();
        const fetcher = answering("something-else");
        vi.stubGlobal("fetch", fetcher);

        store.rememberServedBuild(null);

        expect(await store.checkForNewBuild()).toBe(false);
        expect(store.newBuildReady()).toBe(false);
        // Not even asked: there is nothing to compare the answer against.
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("reports the same build as no change", async () => {
        const store = await load();
        vi.stubGlobal("fetch", answering("abc123"));

        store.rememberServedBuild("abc123");

        expect(await store.checkForNewBuild()).toBe(false);
        expect(store.newBuildReady()).toBe(false);
    });

    it("tells its listeners once the answer changes", async () => {
        const store = await load();
        vi.stubGlobal("fetch", answering("def456"));
        const listener = vi.fn();
        store.subscribeToBuild(listener);

        store.rememberServedBuild("abc123");

        expect(await settle(store.checkForNewBuild())).toBe(true);
        expect(store.newBuildReady()).toBe(true);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it("stays changed even if the next answer is the old build again", async () => {
        const store = await load();
        // A rollover serves both for a few seconds, so the next poll can land on the
        // container that is on its way out.
        vi.stubGlobal("fetch", answering("def456", "def456", "abc123"));

        store.rememberServedBuild("abc123");
        await settle(store.checkForNewBuild());
        await settle(store.checkForNewBuild());

        expect(store.newBuildReady()).toBe(true);
    });

    it("treats a check it could not make as no change", async () => {
        const store = await load();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw new Error("offline");
            })
        );

        store.rememberServedBuild("abc123");

        expect(await store.checkForNewBuild()).toBe(false);
        expect(store.newBuildReady()).toBe(false);
    });

    it("asks once for a burst of checks rather than once each", async () => {
        const store = await load();
        const fetcher = answering("def456");
        vi.stubGlobal("fetch", fetcher);

        store.rememberServedBuild("abc123");
        const all = Promise.all([
            store.checkForNewBuild(),
            store.checkForNewBuild(),
            store.checkForNewBuild()
        ]);

        expect(await settle(all)).toEqual([true, true, true]);
        // The first answer and its confirmation, shared by all three.
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("does not believe a different answer that does not hold", async () => {
        const store = await load();
        vi.stubGlobal("fetch", answering("def456", "abc123"));

        store.rememberServedBuild("abc123");

        expect(await settle(store.checkForNewBuild())).toBe(false);
        expect(store.newBuildReady()).toBe(false);
    });

    it("believes a refused call at once, without waiting to confirm", async () => {
        const store = await load();
        const fetcher = answering("def456");
        vi.stubGlobal("fetch", fetcher);

        store.rememberServedBuild("abc123");

        expect(await store.checkForNewBuild({ failed: true })).toBe(true);
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("never calls the old container answering mid-rollover an update", async () => {
        // The tab was on abc123, reloaded into def456, and the next poll reaches
        // the old container that has not been stopped yet - twice in a row.
        let store = await load();
        store.rememberServedBuild("abc123");
        store = await load();
        const fetcher = answering("abc123");
        vi.stubGlobal("fetch", fetcher);
        store.rememberServedBuild("def456");

        expect(await settle(store.checkForNewBuild())).toBe(false);
        expect(store.newBuildReady()).toBe(false);
        // Known on the first answer; no confirmation needed.
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("answers the current build, or undefined when it could not ask", async () => {
        const store = await load();
        vi.stubGlobal("fetch", answering("def456"));
        expect(await store.fetchCurrentBuild()).toBe("def456");

        vi.stubGlobal("fetch", answering(null));
        expect(await store.fetchCurrentBuild()).toBeNull();

        vi.stubGlobal(
            "fetch",
            vi.fn(async () => ({ ok: false, json: async () => ({}) }))
        );
        expect(await store.fetchCurrentBuild()).toBeUndefined();
    });

    it("falls back to the stamp in the page's head before the shell reports one", async () => {
        vi.stubGlobal("document", {
            querySelector: (selector: string) =>
                selector === 'meta[name="polaris-build"]'
                    ? { getAttribute: (name: string) => (name === "content" ? "abc123" : null) }
                    : null
        });
        const store = await load();
        expect(store.servedBuild()).toBe("abc123");

        store.rememberServedBuild("def456");
        expect(store.servedBuild()).toBe("def456");
    });
});
