import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    waiting: null as { id: string; tool: string; session: { title: string } } | null,
    answered: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: { agentPermissionRequest: { findFirst: async () => db.waiting, count: async () => 0 } }
}));
vi.mock("@/lib/agents/session-service", () => ({ getSession: async () => null }));
vi.mock("@/lib/agents/session-permissions", () => ({
    PERMISSION_WAIT_MS: 60_000,
    answerPermission: async (id: string) => {
        db.answered.push(id);
        return { ok: true };
    }
}));

import { agentDeckActions, SEEN_MS } from "@/lib/deck/agent-actions";

const caller = { userId: "u", isAdmin: false, keyId: "k", scopes: [], locale: "en-US" } as never;
const approve = agentDeckActions().find((action) => action.id === "agents.approve")! as unknown as {
    read(options: object, caller: never): Promise<unknown>;
    run(options: object, caller: never): Promise<{ ok: boolean }>;
};
const request = (id: string) => ({ id, tool: "Bash", session: { title: id } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("allowing an agent's request from a deck", () => {
    it("answers only the request its key was showing", async () => {
        db.waiting = request("first");
        await approve.read({}, caller);
        vi.advanceTimersByTime(SEEN_MS);
        db.waiting = request("second");
        expect((await approve.run({}, caller)).ok).toBe(false);
        expect(db.answered).toEqual([]);

        vi.advanceTimersByTime(SEEN_MS);
        expect((await approve.run({}, caller)).ok).toBe(true);
        expect(db.answered).toEqual(["second"]);
    });
});
