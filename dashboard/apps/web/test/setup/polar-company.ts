/**
 * A company's spending limits are read from the database before every model
 * call, and a limit that cannot be read stops it. Tests of everything else have
 * no database and no limits; the test of the limits themselves unmocks them.
 */

import { vi } from "vitest";

vi.mock("@/lib/polar/company/limits", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    limitsFor: async () => [],
    limitStates: async () => [],
    companyLimitReached: async () => false,
    countSpend: async () => undefined
}));
