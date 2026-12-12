import { describe, expect, it } from "vitest";
import {
    decideRestart,
    isServerSideFailure,
    RESTART_DELAYS_MS,
    RESTART_WAIT_MS,
    restartDelay,
    shouldWatchRestart
} from "@/lib/server-restart";

const look = {
    probe: "build-a",
    served: "build-a",
    sawDown: false,
    updating: false,
    elapsedMs: 0
} as const;

describe("isServerSideFailure", () => {
    it("recognizes a Server Components render failure, a digest, and the edge's gateway answers", () => {
        expect(
            isServerSideFailure({
                message:
                    "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error."
            })
        ).toBe(true);
        expect(isServerSideFailure({ message: "anything", digest: "3140382765" })).toBe(true);
        expect(isServerSideFailure({ message: "Request failed with 502 Bad Gateway" })).toBe(true);
        expect(isServerSideFailure({ message: "Service Unavailable" })).toBe(true);
        expect(isServerSideFailure({ message: "connect ECONNREFUSED 10.0.0.1:3000" })).toBe(true);
    });

    it("leaves a fault in the page alone", () => {
        expect(
            isServerSideFailure({ message: "Cannot read properties of undefined (reading 'id')" })
        ).toBe(false);
        expect(isServerSideFailure({ message: "Port 5020 is busy" })).toBe(false);
        expect(isServerSideFailure(null)).toBe(false);
    });
});

describe("shouldWatchRestart", () => {
    it("watches a request that never reached the server only while an update is under way", () => {
        expect(shouldWatchRestart({ message: "Failed to fetch" }, true)).toBe(true);
        expect(shouldWatchRestart({ message: "Failed to fetch" }, false)).toBe(false);
        expect(shouldWatchRestart({ message: "x", digest: "1" }, false)).toBe(true);
    });
});

describe("decideRestart", () => {
    it("waits while the server does not answer", () => {
        expect(decideRestart({ ...look, probe: undefined })).toBe("wait");
    });

    it("reloads once the server answers with a new build, or after having been down, or during an update", () => {
        expect(decideRestart({ ...look, probe: "build-b" })).toBe("reload");
        expect(decideRestart({ ...look, sawDown: true })).toBe("reload");
        expect(decideRestart({ ...look, updating: true })).toBe("reload");
        expect(decideRestart({ ...look, probe: null, sawDown: true })).toBe("reload");
    });

    it("shows the real error when the server answers at once, on the same build, with no update", () => {
        expect(decideRestart(look)).toBe("ordinary");
        expect(decideRestart({ ...look, probe: null })).toBe("ordinary");
        expect(decideRestart({ ...look, served: null })).toBe("ordinary");
    });

    it("gives up waiting after the bound and shows the failure", () => {
        expect(decideRestart({ ...look, probe: undefined, elapsedMs: RESTART_WAIT_MS })).toBe(
            "ordinary"
        );
        expect(decideRestart({ ...look, probe: "build-b", elapsedMs: RESTART_WAIT_MS + 1 })).toBe(
            "ordinary"
        );
    });
});

describe("restartDelay", () => {
    it("backs off, then keeps the longest pause", () => {
        expect(restartDelay(0)).toBe(RESTART_DELAYS_MS[0]);
        expect(restartDelay(1)).toBeGreaterThan(restartDelay(0));
        expect(restartDelay(99)).toBe(RESTART_DELAYS_MS[RESTART_DELAYS_MS.length - 1]);
        expect(restartDelay(-1)).toBe(RESTART_DELAYS_MS[0]);
    });
});
