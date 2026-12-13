import { describe, expect, it } from "vitest";
import * as limits from "../src/session-limits";

const layer = (patch: Partial<limits.SessionLimitLayer>): limits.SessionLimitLayer => ({
    ...limits.EMPTY_SESSION_LIMIT_LAYER,
    ...patch
});

describe("stacking", () => {
    it("is exactly today's behavior when nothing is set", () => {
        const stacked = limits.stackSessionLimits(
            limits.sessionLimitLayersFor({
                isAdmin: false,
                instance: limits.EMPTY_SESSION_LIMIT_LAYER,
                organizations: [limits.EMPTY_SESSION_LIMIT_LAYER],
                account: limits.EMPTY_SESSION_LIMIT_LAYER
            })
        );
        expect(stacked).toEqual(limits.NO_SESSION_LIMITS);
    });

    it("takes the smallest cap and names who set it", () => {
        const stacked = limits.stackSessionLimits([
            { source: "instance", limits: layer({ maxSignedIn: 5, maxActive: 3 }) },
            { source: "organization", limits: layer({ maxSignedIn: 4 }) },
            { source: "account", limits: layer({ maxSignedIn: 9, maxActive: 2 }) }
        ]);
        expect(stacked.maxSignedIn).toBe(4);
        expect(stacked.from.maxSignedIn).toBe("organization");
        expect(stacked.maxActive).toBe(2);
        expect(stacked.from.maxActive).toBe("account");
    });

    it("keeps the broadest layer as the source on a tie", () => {
        const stacked = limits.stackSessionLimits([
            { source: "instance", limits: layer({ maxSignedIn: 3 }) },
            { source: "account", limits: layer({ maxSignedIn: 3 }) }
        ]);
        expect(stacked.from.maxSignedIn).toBe("instance");
    });

    it("takes the strictest new-device rule and the longest window", () => {
        const stacked = limits.stackSessionLimits([
            {
                source: "instance",
                limits: layer({ newDevice: "passkey", activeWindowMinutes: 10 })
            },
            {
                source: "organization",
                limits: layer({ newDevice: "notify", activeWindowMinutes: 30 })
            },
            { source: "account", limits: layer({ newDevice: "second-step" }) }
        ]);
        expect(stacked.newDevice).toBe("passkey");
        expect(stacked.from.newDevice).toBe("instance");
        expect(stacked.activeWindowMinutes).toBe(30);
    });

    it("lets the most specific layer choose what happens over the cap", () => {
        const stacked = limits.stackSessionLimits([
            { source: "instance", limits: layer({ overflow: "end-oldest" }) },
            { source: "account", limits: layer({ overflow: "choose" }) }
        ]);
        expect(stacked.overflow).toBe("choose");
    });

    it("never holds an instance administrator to an organization's rules", () => {
        const layers = limits.sessionLimitLayersFor({
            isAdmin: true,
            instance: limits.EMPTY_SESSION_LIMIT_LAYER,
            organizations: [layer({ newDevice: "block", maxSignedIn: 1, maxActive: 1 })],
            account: limits.EMPTY_SESSION_LIMIT_LAYER
        });
        expect(limits.stackSessionLimits(layers)).toEqual(limits.NO_SESSION_LIMITS);
    });
});

describe("parsing", () => {
    it("reads anything unreadable as no limits", () => {
        expect(limits.parseSessionLimitLayer(null)).toEqual(limits.EMPTY_SESSION_LIMIT_LAYER);
        expect(limits.parseSessionLimitLayer("{not json")).toEqual(
            limits.EMPTY_SESSION_LIMIT_LAYER
        );
        expect(limits.parseSessionLimitLayer({ maxSignedIn: 0 })).toEqual(
            limits.EMPTY_SESSION_LIMIT_LAYER
        );
        expect(limits.parseSessionLimitLayer({ newDevice: "nuke" })).toEqual(
            limits.EMPTY_SESSION_LIMIT_LAYER
        );
    });

    it("fills fields a newer or older row lacks", () => {
        expect(limits.parseSessionLimitLayer('{"maxActive":2,"future":true}')).toEqual(
            layer({ maxActive: 2 })
        );
    });

    it("refuses unknown keys and out-of-range values from a screen", () => {
        expect(
            limits.sessionLimitLayerInputSchema.safeParse({
                ...limits.EMPTY_SESSION_LIMIT_LAYER,
                extra: 1
            }).success
        ).toBe(false);
        expect(
            limits.sessionLimitLayerInputSchema.safeParse({
                ...limits.EMPTY_SESSION_LIMIT_LAYER,
                maxActive: 101
            }).success
        ).toBe(false);
        expect(
            limits.sessionLimitLayerInputSchema.safeParse({
                ...limits.EMPTY_SESSION_LIMIT_LAYER,
                activeWindowMinutes: 1
            }).success
        ).toBe(false);
        expect(
            limits.sessionLimitLayerInputSchema.safeParse({
                ...limits.EMPTY_SESSION_LIMIT_LAYER,
                maxSignedIn: 1.5
            }).success
        ).toBe(false);
    });
});

describe("inheritance checks", () => {
    const inherited = limits.stackSessionLimits([
        { source: "instance", limits: layer({ maxSignedIn: 3, activeWindowMinutes: 30 }) }
    ]);

    it("names the fields a layer would loosen", () => {
        expect(
            limits.looserThanInherited(
                layer({ maxSignedIn: 4, activeWindowMinutes: 10 }),
                inherited
            )
        ).toEqual(["maxSignedIn", "activeWindowMinutes"]);
        expect(limits.looserThanInherited(layer({ maxSignedIn: 2 }), inherited)).toEqual([]);
        expect(limits.looserThanInherited(limits.EMPTY_SESSION_LIMIT_LAYER, inherited)).toEqual([]);
    });

    it("tells lowering from raising", () => {
        expect(limits.lowersSessionLimits(layer({ maxActive: 2 }), layer({ maxActive: 3 }))).toBe(
            true
        );
        expect(
            limits.lowersSessionLimits(layer({ maxActive: 2 }), layer({ maxActive: null }))
        ).toBe(true);
        expect(
            limits.lowersSessionLimits(
                layer({ newDevice: "block" }),
                layer({ newDevice: "notify" })
            )
        ).toBe(true);
        expect(
            limits.lowersSessionLimits(layer({}), layer({ maxActive: 2, newDevice: "block" }))
        ).toBe(false);
    });
});

describe("devices in use", () => {
    const now = Date.parse("2026-12-13T12:00:00Z");
    const ago = (minutes: number) => new Date(now - minutes * 60_000);
    const row = (sessionId: string, mark: string | null, minutes: number, displaced = false) => ({
        sessionId,
        browserMark: mark,
        machineMark: null,
        lastSeenAt: ago(minutes),
        displacedAt: displaced ? ago(0) : null
    });

    it("counts one device once however many sessions it holds", () => {
        const devices = limits.activeDevices(
            [row("a", "laptop", 1), row("b", "laptop", 2), row("c", "phone", 3)],
            now,
            15,
            "tv"
        );
        expect(devices.map((device) => device.identity)).toEqual(["laptop", "phone"]);
        expect(devices[0]!.sessionIds).toEqual(["a", "b"]);
    });

    it("leaves out idle, displaced and this device", () => {
        const devices = limits.activeDevices(
            [
                row("a", "laptop", 20),
                row("b", "phone", 1, true),
                row("c", "tv", 1),
                row("d", null, 1)
            ],
            now,
            15,
            "tv"
        );
        expect(devices.map((device) => device.identity)).toEqual(["session:d"]);
    });

    it("pauses the least recently used devices to make one seat", () => {
        const devices = limits.activeDevices(
            [row("a", "laptop", 1), row("b", "phone", 5), row("c", "tablet", 9)],
            now,
            15,
            "tv"
        );
        expect(limits.devicesToPause(devices, 2).map((device) => device.identity)).toEqual([
            "tablet",
            "phone"
        ]);
        expect(limits.devicesToPause(devices, 4)).toEqual([]);
    });

    it("counts a session with no marks as its own device", () => {
        expect(limits.sessionDeviceIdentity({ sessionId: "x" })).toBe("session:x");
        expect(limits.sessionDeviceIdentity({ sessionId: "x", machineMark: "m" })).toBe("m");
    });
});

describe("signed-in cap", () => {
    it("ends only as many of the oldest as the new one needs, deterministically", () => {
        const others = [
            { sessionId: "b", lastSeenAt: new Date(5) },
            { sessionId: "a", lastSeenAt: new Date(5) },
            { sessionId: "c", lastSeenAt: new Date(9) }
        ];
        expect(limits.sessionsToEnd(others, 3)).toEqual(["a"]);
        expect(limits.sessionsToEnd(others, 2)).toEqual(["a", "b"]);
        expect(limits.sessionsToEnd(others, 4)).toEqual([]);
    });
});

describe("new devices", () => {
    const base = {
        rule: "block" as const,
        ruleFrom: "instance" as const,
        known: false,
        firstDevice: false,
        isAdmin: false,
        signInMethod: "password",
        secondFactor: null,
        alreadyOwesStep: false,
        canAskStep: true,
        hasPasskey: true,
        hasApprover: false
    };

    it("leaves a known device and an unset rule alone", () => {
        expect(limits.newDeviceAction({ ...base, known: true })).toBe("allow");
        expect(limits.newDeviceAction({ ...base, rule: "off" })).toBe("allow");
    });

    it("lets the account's first device in", () => {
        expect(limits.newDeviceAction({ ...base, firstDevice: true })).toBe("notify");
    });

    it("asks a signed-in device to approve when one exists", () => {
        expect(limits.newDeviceAction({ ...base, hasApprover: true })).toBe("approve");
    });

    it("refuses only a non-administrator held by a rule from above with nobody to approve", () => {
        expect(limits.newDeviceAction(base)).toBe("refuse");
        expect(limits.newDeviceAction({ ...base, isAdmin: true })).toBe("passkey");
        expect(limits.newDeviceAction({ ...base, ruleFrom: "account" })).toBe("passkey");
        expect(
            limits.newDeviceAction({ ...base, isAdmin: true, hasPasskey: false, canAskStep: false })
        ).toBe("notify");
    });

    it("never asks for a step nobody can answer", () => {
        const rule = { ...base, rule: "second-step" as const };
        expect(limits.newDeviceAction(rule)).toBe("second-step");
        expect(limits.newDeviceAction({ ...rule, canAskStep: false })).toBe("notify");
        expect(limits.newDeviceAction({ ...rule, secondFactor: "totp" })).toBe("notify");
        expect(limits.newDeviceAction({ ...rule, secondFactor: "trusted-device" })).toBe(
            "second-step"
        );
        expect(limits.newDeviceAction({ ...rule, signInMethod: "passkey" })).toBe("notify");
        expect(limits.newDeviceAction({ ...rule, canAskStep: false, alreadyOwesStep: true })).toBe(
            "second-step"
        );
    });

    it("asks for a passkey only from an account that holds one", () => {
        const rule = { ...base, rule: "passkey" as const };
        expect(limits.newDeviceAction(rule)).toBe("passkey");
        expect(limits.newDeviceAction({ ...rule, hasPasskey: false })).toBe("second-step");
        expect(limits.newDeviceAction({ ...rule, signInMethod: "passkey" })).toBe("notify");
    });

    it("treats a code scanned on a signed-in device as its approval", () => {
        expect(limits.newDeviceAction({ ...base, signInMethod: "qr-code" })).toBe("notify");
    });
});
