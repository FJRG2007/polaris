/**
 * Failed runs of one repository are one line on the bell.
 *
 * Every run links to its own page, so a notice keyed on its words and link never
 * matched the one before it, and a repository whose reviews kept failing put
 * "Agent run on ... has failed" on the bell once per pull request.
 */

import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    notify: vi.fn(async (_input: { dedupKey?: string | null; href?: string }) => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
                id: where.id,
                startedById: null,
                repo: { ownerId: "owner", repoFullName: "acme/widgets" }
            }))
        }
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: state.notify, pushNotice: vi.fn() }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));

import { noticeRunFinished } from "@/lib/agents/agent-notices";

describe("a finished run's notice", () => {
    it("shares one key per repository and outcome, whichever run it was", async () => {
        await noticeRunFinished("run-a", "failed");
        await noticeRunFinished("run-b", "failed");
        await noticeRunFinished("run-c", "succeeded");

        const [first, second, third] = state.notify.mock.calls.map((call) => call[0]);
        expect(first?.dedupKey).toBe("agent.run:failed:acme/widgets");
        expect(second?.dedupKey).toBe(first?.dedupKey);
        expect(second?.href).not.toBe(first?.href);
        expect(third?.dedupKey).toBe("agent.run:succeeded:acme/widgets");
    });
});
