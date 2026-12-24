/**
 * A failed start whose machine could not be asked is not work worth keeping:
 * its container used to run for days because "could not reach it" was kept as
 * if it were unpushed commits.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock("@polaris/db", () => ({
    prisma: { agentSession: { findUnique: async () => state.row } }
}));

const { neverStarted } = await import("@/lib/agents/session-work");

const kept = (reason: string, commits = 0) => ({ kind: "kept", commits, branch: "polaris/x", reason }) as never;
const dead = { state: "failed", lastEventAt: null, vendorSessionId: null };

describe("neverStarted", () => {
    beforeEach(() => {
        state.row = dead;
    });

    it("lets go of a failed start whose container could not be reached", async () => {
        expect(await neverStarted("s", kept("unreachable"))).toBe(true);
        expect(await neverStarted("s", kept("other"))).toBe(true);
    });

    it("keeps a session that ran, or committed, or whose push was refused", async () => {
        state.row = { ...dead, lastEventAt: new Date() };
        expect(await neverStarted("s", kept("unreachable"))).toBe(false);
        state.row = { ...dead, vendorSessionId: "abc" };
        expect(await neverStarted("s", kept("unreachable"))).toBe(false);
        state.row = dead;
        expect(await neverStarted("s", kept("unreachable", 2))).toBe(false);
        expect(await neverStarted("s", kept("auth"))).toBe(false);
    });

    it("keeps a session that is still going, and says nothing about outcomes that were not kept", async () => {
        state.row = { ...dead, state: "running" };
        expect(await neverStarted("s", kept("unreachable"))).toBe(false);
        expect(await neverStarted("s", { kind: "none" })).toBe(false);
    });
});
