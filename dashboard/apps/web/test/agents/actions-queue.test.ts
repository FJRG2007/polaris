import { describe, expect, it } from "vitest";
import { ACTIONS_BUSY_AT, executionFor } from "@/lib/agents/actions-queue";

const base = { configured: "actions" as const, queued: 0, serverCapable: true };

describe("where a run goes when the Actions queue is busy", () => {
    it("stays on Actions below the threshold and when the queue is unknown", () => {
        expect(executionFor({ ...base, queued: ACTIONS_BUSY_AT - 1 })).toBe("actions");
        expect(executionFor({ ...base, queued: null })).toBe("actions");
    });

    it("moves to this server once the queue is busy, but only when it can run containers", () => {
        expect(executionFor({ ...base, queued: ACTIONS_BUSY_AT })).toBe("server");
        expect(executionFor({ ...base, queued: 50, serverCapable: false })).toBe("actions");
    });

    it("never moves a repository set to runners or to the server", () => {
        expect(executionFor({ ...base, configured: "runners", queued: 99 })).toBe("runners");
        expect(executionFor({ ...base, configured: "server", queued: 99 })).toBe("server");
    });
});
