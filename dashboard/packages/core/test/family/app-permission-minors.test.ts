/**
 * What a minor may hold of an installed app's own permissions (BUG-0230): the
 * level its manifest gives (`permissionDefs[].minor`), and the floor - never on
 * a child's account, whatever a guardian allows - when it says nothing.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
    deniedPermissions,
    minorCeiling,
    registerAppPermissionMinors,
    registerAppPermissions,
    retainAppPermissionMinors,
    retainAppPermissions,
    stageLevel,
    type MinorCapability
} from "../../src/index.js";

const key = (value: string) => value as MinorCapability;

afterEach(() => {
    retainAppPermissionMinors([]);
    retainAppPermissions([]);
});

function register(minor: unknown): void {
    const definitions = [
        { key: "widgets.use", label: "Use widgets", minor },
        { key: "widgets.silent", label: "Say nothing" }
    ];
    registerAppPermissions("widgets", "Widgets", definitions);
    registerAppPermissionMinors("widgets", definitions);
}

describe("an app's permission on a minor's account", () => {
    it("stays at the floor when its manifest says nothing, as before", () => {
        register(undefined);
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("floor");
        const ceiling = minorCeiling({ stage: "teen", overrides: [{ key: key("widgets.use"), effect: "allow" }], belowConsentAge: false });
        expect(ceiling.allowed.has(key("widgets.use"))).toBe(false);
        expect(deniedPermissions(ceiling)).toContain("widgets.use");
    });

    it("follows the shape its manifest names", () => {
        register("builder");
        expect(stageLevel("child", key("widgets.use"), false)).toBe("off");
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("guardian");
        // Off until a guardian allows it, then on; an undeclared sibling stays down.
        const before = minorCeiling({ stage: "teen", belowConsentAge: false });
        expect(before.allowed.has(key("widgets.use"))).toBe(false);
        const after = minorCeiling({
            stage: "teen",
            overrides: [
                { key: key("widgets.use"), effect: "allow" },
                { key: key("widgets.silent"), effect: "allow" }
            ],
            belowConsentAge: false
        });
        expect(after.allowed.has(key("widgets.use"))).toBe(true);
        expect(after.allowed.has(key("widgets.silent"))).toBe(false);
        expect(deniedPermissions(after)).not.toContain("widgets.use");
        expect(deniedPermissions(after)).toContain("widgets.silent");
    });

    it("takes a level per stage, and ignores a setting that is not one", () => {
        register(["off", "off", "on", "on", "on"]);
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("on");
        register("everything");
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("floor");
        register(["on", "on"]);
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("floor");
    });

    it("never opens another app's permission or one of Polaris's own", () => {
        registerAppPermissionMinors("intruder", [
            { key: "widgets.use", minor: "everyday" },
            { key: "users.manage", minor: "everyday" }
        ]);
        expect(stageLevel("teen", key("widgets.use"), false)).toBe("floor");
        expect(stageLevel("teen", key("users.manage"), false)).toBe("floor");
    });
});
