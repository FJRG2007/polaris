import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    polarPreference: { findUnique: vi.fn(), upsert: vi.fn() },
    polarDomainRule: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), upsert: vi.fn() }
}));
const policy = vi.hoisted(() => ({ maxPermissionMode: "bypass" as "ask" | "auto" | "bypass" }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/polar/access", () => ({ readPolarPolicy: vi.fn(async () => policy) }));

import { permissionState, saveDomainRule, setPermissions } from "@/lib/polar/permission-store";

const USER = "0193b3a2-0000-7000-8000-00000000aaaa";
const row = (pattern: string, effect: string) => ({
    id: "r1",
    pattern,
    effect,
    createdAt: new Date(0)
});

describe("the administrator's cap, on the server", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        policy.maxPermissionMode = "bypass";
        db.polarPreference.findUnique.mockResolvedValue({
            permissionMode: "bypass",
            autoApprove: ["run_commands", "send_messages"]
        });
        db.polarDomainRule.findMany.mockResolvedValue([
            row("trusted.example", "allow"),
            row("blocked.example", "deny")
        ]);
        db.polarDomainRule.findUnique.mockResolvedValue(null);
        db.polarDomainRule.count.mockResolvedValue(0);
        db.polarDomainRule.upsert.mockImplementation(async ({ create }) =>
            row(create.pattern, create.effect)
        );
    });

    it("drops auto-approved kinds and trusted sites under a cap below Bypass", async () => {
        policy.maxPermissionMode = "ask";
        const state = await permissionState(USER);
        expect(state.mode).toBe("ask");
        expect(state.categories).toEqual([]);
        expect(state.rules.map((rule) => rule.effect)).toEqual(["deny"]);
    });

    it("keeps them under Bypass", async () => {
        const state = await permissionState(USER);
        expect(state.categories).toEqual(["run_commands", "send_messages"]);
        expect(state.rules).toHaveLength(2);
    });

    it("refuses to save auto-approved kinds or trust under the cap, but always takes a block", async () => {
        policy.maxPermissionMode = "auto";
        await expect(setPermissions(USER, { categories: ["run_commands"] })).resolves.toBe(
            "above_cap"
        );
        await expect(saveDomainRule(USER, "trusted.example", "allow")).resolves.toBe("above_cap");
        await expect(saveDomainRule(USER, "trusted.example", "read")).resolves.toBe("above_cap");
        await expect(saveDomainRule(USER, "blocked.example", "deny")).resolves.toMatchObject({
            effect: "deny"
        });
        expect(db.polarPreference.upsert).not.toHaveBeenCalled();
    });

    it("trust for reading never narrows a rule already there", async () => {
        db.polarDomainRule.findUnique.mockResolvedValue(row("trusted.example", "allow"));
        await expect(saveDomainRule(USER, "trusted.example", "read")).resolves.toMatchObject({
            effect: "allow"
        });
        expect(db.polarDomainRule.upsert).not.toHaveBeenCalled();
    });
});
