/**
 * When a tab leaves the public domain for the same Polaris on the local network,
 * and when it comes back. Pinned: a blip is not an outage, nothing is lost by
 * leaving, an update is never fled from, the desktop app moves its own window,
 * and the way back waits for the domain to answer several times in a row.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    ANSWERS_BEFORE_BACK,
    awayStep,
    backStep,
    DOWN_BEFORE_MOVE_MS,
    FAILURES_BEFORE_MOVE,
    localNetworkAccess,
    type AwayInput,
    type BackInput
} from "@/lib/address-failover";

const NOW = 1_000_000;

function away(change: Partial<AwayInput> = {}): AwayInput {
    return {
        reachable: false,
        failures: FAILURES_BEFORE_MOVE,
        downSince: NOW - DOWN_BEFORE_MOVE_MS,
        now: NOW,
        updating: false,
        desktop: false,
        offer: { proven: true },
        ticket: true,
        safe: true,
        ...change
    };
}

function back(change: Partial<BackInput> = {}): BackInput {
    return {
        home: "https://polaris.example.com",
        answers: ANSWERS_BEFORE_BACK,
        updating: false,
        desktop: false,
        safe: true,
        ...change
    };
}

describe("leaving the domain for the local network", () => {
    it("goes once the domain stayed silent for a few probes and a few seconds", () => {
        expect(awayStep(away())).toBe("move");
    });

    it("does not take one unanswered probe, or two quick refusals, for an outage", () => {
        expect(awayStep(away({ failures: 1 }))).toBe("wait");
        expect(awayStep(away({ downSince: NOW - 1_000 }))).toBe("wait");
    });

    it("waits while leaving would lose something on the page", () => {
        expect(awayStep(away({ safe: false }))).toBe("hold");
    });

    it("stays while the domain answers", () => {
        expect(awayStep(away({ reachable: true, failures: 0, downSince: null }))).toBe("none");
    });

    it("never flees an update: the local address is the same server going down with it", () => {
        expect(awayStep(away({ updating: true }))).toBe("none");
    });

    it("leaves an unproven address, or one this tab has no ticket for, to the reader's click", () => {
        expect(awayStep(away({ offer: { proven: false } }))).toBe("none");
        expect(awayStep(away({ ticket: false }))).toBe("none");
        expect(awayStep(away({ offer: null }))).toBe("none");
    });

    it("leaves the desktop app to move its own window", () => {
        expect(awayStep(away({ desktop: true }))).toBe("none");
    });
});

describe("going back to the domain", () => {
    it("goes back once the domain answered several times in a row", () => {
        expect(backStep(back())).toBe("move");
    });

    it("does not bounce back on the first answer after an outage", () => {
        for (let answers = 0; answers < ANSWERS_BEFORE_BACK; answers += 1) {
            expect(backStep(back({ answers }))).toBe("wait");
        }
    });

    it("waits while leaving would lose something on the page", () => {
        expect(backStep(back({ safe: false }))).toBe("hold");
    });

    it("does nothing for a tab no move brought here, during an update, or in the desktop app", () => {
        expect(backStep(back({ home: null }))).toBe("none");
        expect(backStep(back({ updating: true }))).toBe("none");
        expect(backStep(back({ desktop: true }))).toBe("none");
    });
});

describe("the browser's local network permission", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("reads the granular permission, never the legacy name", async () => {
        const query = vi.fn(async () => ({ state: "prompt" }));
        vi.stubGlobal("navigator", { permissions: { query } });
        expect(await localNetworkAccess()).toBe("prompt");
        expect(query).toHaveBeenCalledWith({ name: "local-network" });
    });

    it("is unknown in a browser that does not gate the local network", async () => {
        vi.stubGlobal("navigator", {
            permissions: {
                query: async () => {
                    throw new TypeError("not a valid permission name");
                }
            }
        });
        expect(await localNetworkAccess()).toBe("unknown");
        vi.stubGlobal("navigator", {});
        expect(await localNetworkAccess()).toBe("unknown");
    });
});
