/**
 * What apps declare they can be limited by, and which quota wins when several
 * are set for one account.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
    appRestrictions,
    effectiveQuota,
    limitDefinition,
    registerAppRestrictions,
    retainAppRestrictions,
    suspensionPermissions
} from "../../../../packages/core/src/app-limits";

afterEach(() => retainAppRestrictions([]));

describe("effectiveQuota", () => {
    it("takes the account's own value over its groups'", () => {
        expect(
            effectiveQuota([
                { principalType: "group", amount: 9 },
                { principalType: "user", amount: 1 }
            ])
        ).toBe(1);
    });

    it("takes the most generous of the groups' and policies'", () => {
        expect(
            effectiveQuota([
                { principalType: "group", amount: 2 },
                { principalType: "policy", amount: 5 }
            ])
        ).toBe(5);
        expect(effectiveQuota([])).toBeNull();
    });
});

describe("what a manifest registers", () => {
    it("keeps only the app's own limits and never another app's areas", () => {
        registerAppRestrictions("sample", {
            limitDefs: [
                { id: "sample.servers", kind: "count", label: "Servers" },
                { id: "drive.files", kind: "count", label: "Files" }
            ],
            suspendable: {
                areas: ["drive", "users", "extra"],
                scopes: [{ id: "bad", permissions: ["drive.read"], label: "Bad" }]
            }
        });
        expect(limitDefinition("sample.servers")?.kind).toBe("count");
        expect(limitDefinition("drive.files")).toBeNull();
        expect(suspensionPermissions("sample", "")).toEqual(["sample.*", "extra.*"]);
        expect(suspensionPermissions("sample", "bad")).toBeNull();
    });

    it("leaves core's apps as core declares them, and forgets a withdrawn app", () => {
        registerAppRestrictions("tasks", { suspendable: { areas: ["drive"] } });
        expect(suspensionPermissions("tasks", "")).toEqual(["tasks.*"]);
        registerAppRestrictions("sample", { suspendable: {} });
        retainAppRestrictions([]);
        expect(appRestrictions().some((entry) => entry.app === "sample")).toBe(false);
    });
});
