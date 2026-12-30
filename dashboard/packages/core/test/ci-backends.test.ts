import { describe, expect, it } from "vitest";
import {
    ciGroupInputSchema,
    circleciConfigSchema,
    classifyCiFailure,
    cooldownUntil,
    orderMembers,
    skipReason,
    type CiMemberState,
    cheapestSize,
    cloudMinimum,
    cloudRunnerConfigSchema,
    vmCost
} from "../src/ci-backends.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = Date.UTC(2026, 0, 15);

function state(id: string | null, over: Partial<CiMemberState> = {}): CiMemberState {
    return {
        member: id ? { kind: "backend", id } : { kind: "own" },
        ready: true,
        inFlight: 0,
        capacity: 2,
        minutesUsed: 0,
        monthlyMinutes: null,
        cooldownUntil: null,
        ...over
    };
}

const keys = (list: CiMemberState[]) => list.map((entry) => (entry.member.kind === "own" ? "own" : entry.member.id));

describe("ci backend groups", () => {
    it("keeps the written order on fallback", () => {
        expect(keys(orderMembers("fallback", [state(A), state(null)], 7, NOW))).toEqual([A, "own"]);
    });

    it("takes turns on rotation", () => {
        const list = [state(null), state(A), state(B)];
        expect(keys(orderMembers("rotation", list, 1, NOW))).toEqual([A, B, "own"]);
        expect(keys(orderMembers("rotation", list, 3, NOW))).toEqual(["own", A, B]);
    });

    it("prefers the least busy on balance", () => {
        const list = [state(null, { inFlight: 1 }), state(A), state(B, { inFlight: 1 })];
        expect(keys(orderMembers("balance", list, 0, NOW))).toEqual([A, "own", B]);
    });

    it("passes over what cannot take a job", () => {
        expect(skipReason(state(A, { ready: false }), NOW)).toBe("setup");
        expect(skipReason(state(A, { cooldownUntil: NOW + 1 }), NOW)).toBe("cooldown");
        expect(skipReason(state(A, { cooldownUntil: NOW - 1 }), NOW)).toBeNull();
        expect(skipReason(state(A, { monthlyMinutes: 10, minutesUsed: 10 }), NOW)).toBe("quota");
        expect(skipReason(state(A, { inFlight: 2 }), NOW)).toBe("full");
    });

    it("reads a provider's refusal", () => {
        expect(classifyCiFailure(401, "nope")).toBe("credentials");
        expect(classifyCiFailure(400, "Organization is out of credits")).toBe("quota");
        expect(classifyCiFailure(429, "")).toBe("rate");
        expect(classifyCiFailure(503, "")).toBe("outage");
        expect(classifyCiFailure(null, "fetch failed")).toBe("outage");
        expect(classifyCiFailure(404, "Project not found")).toBe("setup");
    });

    it("never cools a spent quota for more than a day", () => {
        expect(cooldownUntil("quota", NOW)).toBe(NOW + 24 * 60 * 60_000);
        expect(cooldownUntil("quota", Date.UTC(2026, 0, 31, 23))).toBe(Date.UTC(2026, 1, 1));
    });

    it("refuses a member listed twice and a slug that climbs paths", () => {
        const twice = { name: "g", mode: "fallback", members: [{ kind: "own" }, { kind: "own" }] };
        expect(ciGroupInputSchema.safeParse(twice).success).toBe(false);
        expect(circleciConfigSchema.safeParse({ projectSlug: "gh/../b", repo: "a/b" }).success).toBe(false);
        expect(circleciConfigSchema.safeParse({ projectSlug: "gh/a/b/c", repo: "a/b" }).success).toBe(false);
        expect(circleciConfigSchema.safeParse({ projectSlug: "gh/a/b", repo: "a/b" }).success).toBe(true);
    });
});

describe("a rented machine", () => {
    const size = (id: string, cpus: number, memoryGb: number, priceHourly: number | null, arm = false) => ({
        id,
        cpus,
        memoryGb,
        priceHourly,
        arm
    });

    it("is the cheapest x64 size that fits the pool's labels", () => {
        const sizes = [size("tiny", 1, 2, 1), size("arm", 4, 8, 1, true), size("dear", 2, 4, 9), size("fit", 2, 4, 3)];
        expect(cheapestSize(sizes, cloudMinimum(["polaris"]))?.id).toBe("fit");
        expect(cloudMinimum(["polaris-4cpu", "16gb"])).toEqual({ cpus: 4, memoryGb: 16 });
        expect(cheapestSize(sizes, { cpus: 8, memoryGb: 32 })).toBeNull();
    });

    it("is bounded by default", () => {
        expect(cloudRunnerConfigSchema.parse({ region: "fsn1" })).toEqual({
            region: "fsn1",
            size: "",
            maxVms: 2,
            lifetimeMinutes: 120,
            spendCap: 10
        });
    });

    it("costs every started hour", () => {
        expect(vmCost(2, 0, 1)).toBe(2);
        expect(vmCost(2, 0, 3_600_001)).toBe(4);
    });
});
