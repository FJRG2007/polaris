/**
 * Decision 4: signing out asks only when it would lose the account's sealed
 * history - this browser is the last holder and nothing backs it up.
 */

import { describe, expect, it, vi } from "vitest";
import {
    losesHistory,
    signOutRisk,
    signOutLosesHistory,
    RISK_DEADLINE_MS,
    type SignOutSources
} from "@/lib/chat/e2ee/sign-out-risk";

const USER = "0190f0a0-0000-7000-8000-0000000000a1";
const alone = { holdsDevice: true, sealedHistory: true, otherDevices: 0, backup: false };

describe("what signing out loses", () => {
    it("is history only when this browser is the last holder and nothing backs it up", () => {
        expect(losesHistory(alone)).toBe(true);
    });

    it("is nothing when another device of the account is in use", () => {
        expect(losesHistory({ ...alone, otherDevices: 1 })).toBe(false);
    });

    it("is nothing when a recovery code, password lock or passkey lock can bring it back", () => {
        expect(losesHistory({ ...alone, backup: true })).toBe(false);
    });

    it("is nothing when there is no sealed history, or this browser holds no device", () => {
        expect(losesHistory({ ...alone, sealedHistory: false })).toBe(false);
        expect(losesHistory({ ...alone, holdsDevice: false })).toBe(false);
    });
});

function sources(over: Partial<SignOutSources> = {}): SignOutSources {
    return {
        deviceHere: () => "device-mine-01",
        risk: async () => ({ otherDevices: 0, sealedGroups: true }),
        backup: async () => false,
        ...over
    };
}

describe("asking before a sign-out", () => {
    it("asks when this browser is the last holder of sealed history with no backup", async () => {
        expect(await signOutLosesHistory(USER, sources())).toBe(true);
    });

    it("signs out without a word when another device holds it, a backup exists, or there is nothing sealed", async () => {
        expect(
            await signOutLosesHistory(
                USER,
                sources({ risk: async () => ({ otherDevices: 2, sealedGroups: true }) })
            )
        ).toBe(false);
        expect(await signOutLosesHistory(USER, sources({ backup: async () => true }))).toBe(false);
        expect(
            await signOutLosesHistory(
                USER,
                sources({ risk: async () => ({ otherDevices: 0, sealedGroups: false }) })
            )
        ).toBe(false);
    });

    it("never asks a browser with no device for the account, and does not even ask the server", async () => {
        let asked = false;
        const none = sources({
            deviceHere: () => null,
            risk: async () => {
                asked = true;
                return null;
            }
        });
        expect(await signOutLosesHistory(USER, none)).toBe(false);
        expect(asked).toBe(false);
    });

    it("asks when the server cannot be reached and no backup is known, but not when one is", async () => {
        const offline = { risk: async () => Promise.reject(new Error("offline")) };
        expect(await signOutLosesHistory(USER, sources(offline))).toBe(true);
        expect(
            await signOutLosesHistory(USER, sources({ ...offline, backup: async () => true }))
        ).toBe(false);
        expect(await signOutLosesHistory(USER, sources({ risk: async () => null }))).toBe(true);
    });

    it("tells a confirmed loss apart from one the server could not confirm", async () => {
        expect(await signOutRisk(USER, sources())).toBe("loses");
        expect(await signOutRisk(USER, sources({ risk: async () => null }))).toBe("unknown");
        expect(
            await signOutRisk(USER, sources({ risk: async () => null, backup: async () => true }))
        ).toBe("none");
        expect(await signOutRisk(USER, sources({ deviceHere: () => null }))).toBe("none");
    });

    it("asks rather than waiting on a lookup that never answers", async () => {
        vi.useFakeTimers();
        try {
            const never = () => new Promise<never>(() => undefined);
            const asked = signOutRisk(USER, sources({ risk: never, backup: never }));
            await vi.advanceTimersByTimeAsync(RISK_DEADLINE_MS);
            expect(await asked).toBe("unknown");
        } finally {
            vi.useRealTimers();
        }
    });

    it("counts an unreadable backup as none", async () => {
        expect(
            await signOutLosesHistory(
                USER,
                sources({ backup: async () => Promise.reject(new Error("x")) })
            )
        ).toBe(true);
    });
});

describe("its words", () => {
    it("exist in both languages, as a title, a description and a button, of similar length", async () => {
        const en = (await import("../../../messages/en-US/components.json")).default
            .signOutLosesHistory;
        const es = (await import("../../../messages/es-ES/components.json")).default
            .signOutLosesHistory;
        for (const key of [
            "title",
            "description",
            "confirm",
            "uncertainTitle",
            "uncertainDescription"
        ] as const) {
            expect(en[key].length).toBeGreaterThan(0);
            expect(es[key].length).toBeGreaterThan(0);
            expect(
                Math.max(en[key].length, es[key].length) / Math.min(en[key].length, es[key].length)
            ).toBeLessThan(1.5);
        }
    });
});
