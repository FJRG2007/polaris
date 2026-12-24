import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: { agentRunner: { findMany: vi.fn(async () => []) } } }));
vi.mock("@/lib/computers/computer-commands", () => ({ sendToRunner: vi.fn(async () => true) }));
vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn(async () => undefined) }));

const { chooseRoute, subscriptionRouteFor } = await import("@/lib/polar/claude-subscription/route");

function deps(over: Partial<{ runner: string | null; linked: boolean; supported: boolean; runnerFails: boolean; linkedFails: boolean }> = {}) {
    const linked = vi.fn(async () => {
        if (over.linkedFails) throw new Error("store down");
        return over.linked ?? false;
    });
    return {
        linked,
        runnerFor: vi.fn(async () => {
            if (over.runnerFails) throw new Error("relay down");
            return over.runner ?? null;
        }),
        serverSupported: () => over.supported ?? true,
        defaultAccount: async () => null
    };
}

describe("chooseRoute", () => {
    it("prefers the person's computer, then the server, then nothing", () => {
        expect(chooseRoute("runner-1", true)).toEqual({ kind: "computer", runnerId: "runner-1" });
        expect(chooseRoute("runner-1", false)).toEqual({ kind: "computer", runnerId: "runner-1" });
        expect(chooseRoute(null, true)).toEqual({ kind: "server" });
        expect(chooseRoute(null, false)).toEqual({ kind: "none" });
    });
});

describe("subscriptionRouteFor", () => {
    it("runs on the computer while one is online, without reading the stored sign-in", async () => {
        const read = deps({ runner: "runner-1", linked: true });
        expect(await subscriptionRouteFor("u1", read)).toEqual({ kind: "computer", runnerId: "runner-1" });
        expect(read.linked).not.toHaveBeenCalled();
    });

    it("runs on the server when no computer is online and a subscription is linked for Code", async () => {
        expect(await subscriptionRouteFor("u1", deps({ linked: true }))).toEqual({ kind: "server" });
    });

    it("has nowhere to run with no computer and nothing linked", async () => {
        expect(await subscriptionRouteFor("u1", deps({ linked: false }))).toEqual({ kind: "none" });
    });

    it("never offers the server where Claude Code cannot run", async () => {
        expect(await subscriptionRouteFor("u1", deps({ linked: true, supported: false }))).toEqual({ kind: "none" });
    });

    it("treats a lookup that fails as not there", async () => {
        expect(await subscriptionRouteFor("u1", deps({ runnerFails: true, linked: true }))).toEqual({ kind: "server" });
        expect(await subscriptionRouteFor("u1", deps({ linkedFails: true }))).toEqual({ kind: "none" });
    });
});
