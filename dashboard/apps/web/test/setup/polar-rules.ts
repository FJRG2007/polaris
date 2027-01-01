/**
 * The AI rules are read from the database before every model call, and fail
 * closed without it. Tests of everything else have no database and no rules; a
 * test of the rules mocks the store itself, which takes precedence.
 */

import { vi } from "vitest";

vi.mock("@/lib/polar/rules/store", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    activeRules: async () => [],
    subjectOfCall: async (
        userId: string | null,
        apiKeyId: string | null,
        agentId: string | null
    ) => ({
        userId,
        apiKeyId,
        agentId,
        orgIds: [],
        teamIds: []
    })
}));

// The external checks are read the same way, and closed the same way.
vi.mock("@/lib/polar/checkpoints/store", () => ({ activeChecks: async () => [] }));
