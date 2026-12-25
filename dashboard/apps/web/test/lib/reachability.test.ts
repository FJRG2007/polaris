/**
 * Telling "Polaris is not answering" from "this device is offline", cheaply.
 *
 * Pinned: nothing is asked until something the app was doing fails the way an
 * unreachable server makes it fail; one probe however many things fail at once;
 * a captive portal's 200 is not Polaris answering; the probes back off while it
 * stays down; and a refusal the server made is not mistaken for silence.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    isNetworkFailure,
    noteRequestFailure,
    noteResponseStatus,
    noteStreamTrouble,
    probeNow,
    reachability,
    resetReachability
} from "@/lib/reachability";
import { OUTAGE_WAIT_MS, runAction } from "@/lib/run-action";

vi.mock("@/lib/new-build", () => ({ checkForNewBuild: async () => false }));

let reply: () => Promise<Response> = async () => polaris();
const fetchMock = vi.fn(() => reply());

function polaris(): Response {
    return new Response(JSON.stringify({ build: null }), { headers: { "content-type": "application/json" } });
}

beforeEach(() => {
    reply = async () => polaris();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: true });
    resetReachability();
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

/** Let a probe started by a signal settle. */
async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
}

describe("what counts as a request that got no answer", () => {
    it("is fetch's own failure and a proxy standing in for the server", () => {
        expect(isNetworkFailure(new TypeError("Failed to fetch"))).toBe(true);
        expect(isNetworkFailure(new Error("An unexpected response was received from the server."))).toBe(true);
    });

    it("is not a refusal, and not a request this page canceled", () => {
        expect(isNetworkFailure(new Error("You do not have access to this."))).toBe(false);
        const aborted = new Error("The operation was aborted.");
        aborted.name = "AbortError";
        expect(isNetworkFailure(aborted)).toBe(false);
    });
});

describe("asking whether Polaris answers", () => {
    it("asks nothing for a failure the server made", async () => {
        noteRequestFailure(new Error("Name is required"));
        noteResponseStatus(500);
        noteResponseStatus(404);
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("asks once however many requests fail together", async () => {
        reply = async () => Promise.reject(new TypeError("Failed to fetch"));
        noteRequestFailure(new TypeError("Failed to fetch"));
        noteRequestFailure(new TypeError("Failed to fetch"));
        noteResponseStatus(502);
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(reachability().reachable).toBe(false);
    });

    it("does not take a captive portal's page for Polaris", async () => {
        reply = async () => new Response("<html>Sign in to the Wi-Fi</html>", { headers: { "content-type": "text/html" } });
        noteResponseStatus(503);
        await settle();
        expect(reachability().reachable).toBe(false);
    });

    it("backs off while Polaris stays down, and says so once it is back", async () => {
        reply = async () => Promise.reject(new TypeError("Failed to fetch"));
        noteRequestFailure(new TypeError("Failed to fetch"));
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        // The next wait is longer than the first.
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        reply = async () => polaris();
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(reachability()).toEqual({ reachable: true, recoveries: 1, failures: 0, downSince: null });
        // And stops asking once it answers.
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("asks again the moment the app gets an answer, instead of waiting out the backoff", async () => {
        reply = async () => Promise.reject(new TypeError("Load failed"));
        noteRequestFailure(new TypeError("Load failed"));
        await settle();
        await vi.advanceTimersByTimeAsync(2000 + 4000 + 8000);
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(reachability().reachable).toBe(false);
        // Polaris is back: a read the page makes is answered, long before the next
        // probe (15 s away) would ask.
        reply = async () => polaris();
        await vi.advanceTimersByTimeAsync(1000);
        noteResponseStatus(200);
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(5);
        expect(reachability()).toMatchObject({ reachable: true, failures: 0, downSince: null });
    });

    it("asks at most once a second from answers while the probe still fails", async () => {
        reply = async () => Promise.reject(new TypeError("Load failed"));
        noteRequestFailure(new TypeError("Load failed"));
        await settle();
        for (let at = 0; at < 10; at += 1) noteResponseStatus(200);
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1000);
        noteResponseStatus(200);
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("asks nothing for an answer while Polaris answers", async () => {
        noteResponseStatus(200);
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("takes no stream cut in the background for silence, and asks again in the foreground", async () => {
        const page = { visibilityState: "hidden" };
        vi.stubGlobal("document", page);
        reply = async () => Promise.reject(new TypeError("Load failed"));
        noteStreamTrouble();
        noteRequestFailure(new TypeError("Load failed"));
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(reachability().reachable).toBe(true);
        page.visibilityState = "visible";
        noteStreamTrouble();
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("leaves an offline device to the offline banner", async () => {
        vi.stubGlobal("navigator", { onLine: false });
        noteRequestFailure(new TypeError("Failed to fetch"));
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("is started by an action that got no answer", async () => {
        reply = async () => Promise.reject(new TypeError("Failed to fetch"));
        const failures: string[] = [];
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const done = runAction(() => Promise.reject(new TypeError("Failed to fetch")), (message) => failures.push(message));
        await settle();
        expect(fetchMock).toHaveBeenCalledWith("/api/version", expect.objectContaining({ cache: "no-store" }));
        expect(reachability().reachable).toBe(false);
        // Polaris stays silent, so the call waits for it and is reported only
        // once the outage outlasts the wait.
        expect(failures).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(OUTAGE_WAIT_MS);
        await done;
        expect(failures).toHaveLength(1);
    });

    it("counts the unanswered probes in a row and when the silence began, for the move to the local network", async () => {
        vi.setSystemTime(1_000_000);
        reply = async () => Promise.reject(new TypeError("Failed to fetch"));
        noteRequestFailure(new TypeError("Failed to fetch"));
        await settle();
        expect(reachability()).toMatchObject({ reachable: false, failures: 1, downSince: 1_000_000 });
        await vi.advanceTimersByTimeAsync(2000);
        expect(reachability()).toMatchObject({ reachable: false, failures: 2, downSince: 1_000_000 });
        reply = async () => polaris();
        await vi.advanceTimersByTimeAsync(4000);
        expect(reachability()).toMatchObject({ reachable: true, failures: 0, downSince: null });
    });

    it("keeps what the server says about an update under way, for the silence that follows", async () => {
        const kept = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => void kept.set(key, value),
            removeItem: (key: string) => void kept.delete(key)
        });
        const { updateInProgress } = await import("@/lib/update-in-progress");
        reply = async () =>
            new Response(JSON.stringify({ build: "b1", updating: true }), { headers: { "content-type": "application/json" } });
        await probeNow();
        expect(updateInProgress()).toBe(true);
        reply = async () =>
            new Response(JSON.stringify({ build: "b2", updating: false }), { headers: { "content-type": "application/json" } });
        await probeNow();
        expect(updateInProgress()).toBe(false);
    });

    it("answers a direct question at once", async () => {
        expect(await probeNow()).toBe(true);
        expect(reachability()).toEqual({ reachable: true, recoveries: 0, failures: 0, downSince: null });
    });
});
