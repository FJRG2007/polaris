/** A copy of a session finds the unpushed work waiting when its machine boots. */

import { describe, expect, it, vi } from "vitest";

const order = vi.hoisted(() => [] as string[]);
const later = vi.hoisted(() => [] as (() => Promise<void>)[]);

vi.mock("next/server", () => ({ after: (work: () => Promise<void>) => later.push(work) }));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/machine/db", () => ({
    machineDb: () => ({ agentMachine: { upsert: async () => undefined } })
}));
vi.mock("@/lib/agents/machine/saved", () => ({
    prepareSave: async () => ({ id: "saved-1", run: async () => true })
}));
vi.mock("@/lib/agents/session-carry", () => ({
    CARRY_PROBLEMS: {},
    packWork: async () => ({ pack: Buffer.from("work") }),
    stageWork: async (id: string) => void order.push(`staged ${id}`)
}));
vi.mock("@/lib/agents/session-runtime", () => ({ runInSession: async () => undefined }));
vi.mock("@/lib/agents/session-fork", () => ({ forkBaseRef: () => "main" }));
vi.mock("@/lib/agents/session-service", () => ({
    SessionRefusal: class extends Error {},
    addSessionMessage: async () => undefined
}));
vi.mock("@/lib/agents/session-api", async () => {
    const image = await import("@/lib/agents/machine/saved-image");
    return {
        // As the queue does it: the saved machine noted, then the boot.
        startAgentSession: async () => {
            await image.noteStartedFrom("copy-1", image.startingFromId()!);
            order.push("booted");
            return { session: { id: "copy-1" } };
        }
    };
});

import { copySessionMachine } from "@/lib/agents/session-copy";

describe("copying a session", () => {
    it("keeps the unpushed work for the copy before it boots", async () => {
        await copySessionMachine(
            { userId: "u1" } as never,
            { id: "s1", repoId: "r1", hostId: null, state: "running" } as never,
            { count: 1, prompt: "go" }
        );
        for (const work of later) await work();
        expect(order).toEqual(["staged copy-1", "booted"]);
    });
});
