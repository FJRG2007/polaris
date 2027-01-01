/** Naming a session's branch again moves its other repositories with it. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/session-review", () => ({ machineOf: async () => ({}) }));
vi.mock("@/lib/agents/session-title", () => ({ helperTitle: async () => null }));
vi.mock("@/lib/agents/session-runtime", () => ({ runInSession: async () => ({}) }));
vi.mock("@/lib/polar/branch-prefix", () => ({ branchPrefixOf: async () => "" }));

const { renameScript } = await import("@/lib/agents/branch-rename");

describe("renameScript", () => {
    it("renames the unpushed branch of each other repository beside the checkout", () => {
        const script = renameScript("/work/repo", "polar/a", "polar/b", ["lib"]);
        expect(script).toContain(`git -C '../lib' branch -m "$from" "$to"`);
        expect(script).toContain(`! git -C '../lib' rev-parse --verify --quiet "refs/remotes/origin/$from"`);
        expect(script.endsWith("echo polaris-rename done")).toBe(true);
    });
});
