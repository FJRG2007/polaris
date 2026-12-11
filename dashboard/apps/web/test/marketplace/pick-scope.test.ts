import { describe, expect, it } from "vitest";
import { ownerKeyOf, ownerKeysFor, pickScopeSchema } from "@/lib/marketplace/pick-scope";

const ORG = "0192f2c0-0000-7000-8000-000000000001";

describe("pick scope", () => {
    it("keys each scope apart", () => {
        expect(ownerKeyOf({ kind: "account" }, "u1")).toBe("account:u1");
        expect(ownerKeyOf({ kind: "org", orgId: ORG }, "u1")).toBe(`org:${ORG}`);
        expect(ownerKeyOf({ kind: "instance" }, "u1")).toBe("instance");
    });

    it("covers a person with the deployment, themselves and each organization", () => {
        expect(ownerKeysFor("u1", [ORG])).toEqual(["instance", "account:u1", `org:${ORG}`]);
    });

    it("rejects a scope that is not one", () => {
        expect(pickScopeSchema.safeParse({ kind: "org", orgId: "nope" }).success).toBe(false);
        expect(pickScopeSchema.safeParse({ kind: "team" }).success).toBe(false);
        expect(pickScopeSchema.safeParse({ kind: "account" }).success).toBe(true);
    });
});
