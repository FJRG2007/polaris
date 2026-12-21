/**
 * The session risk engine's rules: which signals end a session as stolen, which
 * only raise a score, and what the adaptive policy allows - never looser than
 * the security profile.
 */

import { describe, expect, it } from "vitest";
import * as risk from "../src/session-risk.js";

const now = new Date("2026-12-12T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("rotor issuing", () => {
    it("hands out the newest generation again until it has been presented", () => {
        expect(risk.rotorShouldAdvance({ issued: 0, seen: 0, seenAt: null }, now)).toBe(true);
        expect(risk.rotorShouldAdvance({ issued: 5, seen: 4, seenAt: ago(60 * 60_000) }, now)).toBe(
            false
        );
    });

    it("advances at most once per gap, however many tabs ask", () => {
        expect(
            risk.rotorShouldAdvance(
                { issued: 5, seen: 5, seenAt: ago(risk.ROTOR_MIN_GAP_MS - 1) },
                now
            )
        ).toBe(false);
        expect(
            risk.rotorShouldAdvance({ issued: 5, seen: 5, seenAt: ago(risk.ROTOR_MIN_GAP_MS) }, now)
        ).toBe(true);
    });
});

describe("session ceilings", () => {
    const day = 24 * 60;

    it("sets no absolute ceiling when only the default binds", () => {
        const policy = risk.riskSessionPolicy({
            profile: null,
            accountMaxMinutes: 0,
            privateMode: false,
            device: "known",
            level: "low"
        });
        expect(risk.policyCeiling(policy)).toBe(0);
        const shortened = risk.riskSessionPolicy({
            profile: null,
            accountMaxMinutes: 0,
            privateMode: true,
            device: "known",
            level: "low"
        });
        expect(risk.policyCeiling(shortened)).toBe(risk.PRIVATE_SESSION_MINUTES);
    });

    it("keeps a fresh session's tightened ceiling as the policy set it", () => {
        expect(risk.tightenedCeiling(day, null, 0)).toBe(day);
        expect(risk.tightenedCeiling(0, null, 0)).toBe(0);
        expect(risk.tightenedCeiling(60, 60, 5)).toBe(60);
        expect(risk.tightenedCeiling(60, null, 5)).toBe(65);
    });

    it("never cuts a ceiling below the session's age", () => {
        expect(risk.tightenedCeiling(day, null, 10 * day)).toBe(11 * day);
        expect(risk.tightenedCeiling(day, 7 * day, 6 * day)).toBe(7 * day);
        expect(risk.tightenedCeiling(60, null, 10 * day)).toBe(10 * day + 60);
    });

    it("never lengthens a ceiling already set", () => {
        expect(risk.tightenedCeiling(7 * day, day, 0)).toBe(day);
        expect(risk.tightenedCeiling(0, day, 3 * day)).toBe(day);
    });

    it("sets a session's length from what its sign-in showed, not from its use", () => {
        const inUse = (
            [
                "network-jump",
                "fingerprint-drift",
                "concurrent-use",
                "rotor-missing",
                "device-key-lost"
            ] as const
        ).map((code) => risk.riskReason(code));
        expect(risk.scoreRisk(inUse).level).toBe("high");
        expect(risk.lifetimeRiskLevel(inUse)).toBe("low");
        expect(risk.ceilingFromUseSignals("high-risk", inUse)).toBe(true);
        expect(risk.ceilingFromUseSignals("new-device", inUse)).toBe(false);
        const signIn = [risk.riskReason("flagged-device"), risk.riskReason("geo-jump")];
        expect(risk.lifetimeRiskLevel(signIn)).toBe("high");
        expect(risk.ceilingFromUseSignals("high-risk", signIn)).toBe(false);
    });
});

describe("rotating session token", () => {
    it("accepts the newest generation and records a newer one", () => {
        expect(risk.rotorVerdict({ issued: 3, seen: 3, seenAt: ago(60_000) }, 3, now)).toBe("ok");
        expect(risk.rotorVerdict({ issued: 4, seen: 3, seenAt: ago(60_000) }, 4, now)).toBe(
            "advance"
        );
    });

    it("accepts the one before the newest inside the grace, and only refuses it after", () => {
        expect(
            risk.rotorVerdict({ issued: 4, seen: 4, seenAt: ago(risk.ROTOR_GRACE_MS - 1) }, 3, now)
        ).toBe("ok");
        // A phone's request that stalled across a network change: refused, not theft.
        expect(
            risk.rotorVerdict({ issued: 4, seen: 4, seenAt: ago(risk.ROTOR_GRACE_MS + 1) }, 3, now)
        ).toBe("stale");
        expect(risk.rotorVerdict({ issued: 4, seen: 4, seenAt: ago(60 * 60_000) }, 3, now)).toBe(
            "stale"
        );
    });

    it("calls an old copy presented after rotation reuse", () => {
        expect(risk.rotorVerdict({ issued: 6, seen: 6, seenAt: ago(1000) }, 2, now)).toBe("reuse");
        expect(risk.rotorVerdict({ issued: 6, seen: 6, seenAt: ago(1000) }, 4, now)).toBe("reuse");
    });

    it("never calls a generation the browser never received reuse", () => {
        // Issued 5 but the response was lost: the browser still holds 4, the newest presented.
        expect(risk.rotorVerdict({ issued: 5, seen: 4, seenAt: ago(60 * 60_000) }, 4, now)).toBe(
            "ok"
        );
    });

    it("reads a missing rotor as missing (soft), and a session without one as nothing", () => {
        expect(risk.rotorVerdict({ issued: 2, seen: 2, seenAt: now }, null, now)).toBe("missing");
        expect(risk.rotorVerdict({ issued: 0, seen: 0, seenAt: null }, null, now)).toBe("none");
        expect(risk.rotorVerdict({ issued: 2, seen: 2, seenAt: now }, 9, now)).toBe("missing");
    });
});

describe("platform change", () => {
    it("revokes a hinted move between desktop systems and from a phone to a computer", () => {
        expect(risk.platformBreach('"Windows"', '"macOS"')).toBe(true);
        expect(risk.platformBreach("Windows", "Linux")).toBe(true);
        expect(risk.platformBreach("Android", "Windows")).toBe(true);
        expect(risk.platformBreach("iOS", "macOS")).toBe(true);
    });

    it("excuses what a real browser does with nothing stolen", () => {
        // Developer tools emulating a phone.
        expect(risk.platformBreach("Windows", "Android")).toBe(false);
        expect(risk.platformBreach("macOS", "iOS")).toBe(false);
        // An Android phone asking for the desktop site.
        expect(risk.platformBreach("Android", "Linux")).toBe(false);
    });

    it("compares nothing it cannot read", () => {
        expect(risk.platformBreach(null, "Windows")).toBe(false);
        expect(risk.platformBreach("Windows", null)).toBe(false);
        expect(risk.platformBreach('"Unknown"', "Windows")).toBe(false);
        expect(risk.platformBreach("Windows", '"Windows"')).toBe(false);
        expect(risk.platformBreach("ChromeOS", "Chrome OS")).toBe(false);
    });
});

describe("device key", () => {
    it("is nothing to a session without one", () => {
        expect(risk.proofVerdict({ bound: false, provenAt: null, overdueSince: null, now })).toBe(
            "ok"
        );
    });

    it("stands while the last proof is fresh", () => {
        expect(
            risk.proofVerdict({
                bound: true,
                provenAt: ago(risk.PROOF_TTL_MS - 1),
                overdueSince: null,
                now
            })
        ).toBe("ok");
    });

    it("starts counting when the proof lapses and lapses only after continued use without one", () => {
        expect(
            risk.proofVerdict({
                bound: true,
                provenAt: ago(risk.PROOF_TTL_MS + 1),
                overdueSince: null,
                now
            })
        ).toBe("start-overdue");
        expect(
            risk.proofVerdict({
                bound: true,
                provenAt: ago(risk.PROOF_TTL_MS + 1),
                overdueSince: ago(60_000),
                now
            })
        ).toBe("overdue");
        expect(
            risk.proofVerdict({
                bound: true,
                provenAt: ago(risk.PROOF_TTL_MS * 4),
                overdueSince: ago(risk.PROOF_OVERDUE_MS + 1),
                now
            })
        ).toBe("lapsed");
    });
});

describe("soft signals", () => {
    const every: risk.SessionRiskReason[] = risk.SESSION_RISK_SIGNALS.filter(
        (code) => code !== "extension-attested"
    ).map((code) => risk.riskReason(code, 6));

    it("never revoke alone, nor all together", () => {
        for (const reason of every)
            expect(risk.decideSessionRisk(null, [reason]).revoke).toBe(false);
        const all = risk.decideSessionRisk(null, every);
        expect(all.revoke).toBe(false);
        expect(all.level).toBe("high");
        expect(all.score).toBeLessThanOrEqual(100);
    });

    it("only a hard signal revokes", () => {
        expect(risk.decideSessionRisk("token-reuse", []).revoke).toBe(true);
        expect(risk.decideSessionRisk("platform", []).breach).toBe("platform");
    });

    it("weighs fingerprint drift per part, capped", () => {
        expect(risk.riskReason("fingerprint-drift", 1).weight).toBe(10);
        expect(risk.riskReason("fingerprint-drift", 6).weight).toBe(30);
        expect(
            risk.fingerprintDrift(
                { canvas: "a", screen: "b" },
                { canvas: "a", screen: "c", fonts: "x" }
            )
        ).toBe(1);
        expect(risk.fingerprintDrift(null, { canvas: "a" })).toBe(0);
    });

    it("lets the extension lower the score", () => {
        const plain = risk.decideSessionRisk(null, [risk.riskReason("new-device")]);
        const vouched = risk.decideSessionRisk(null, [
            risk.riskReason("new-device"),
            risk.riskReason("extension-attested")
        ]);
        expect(vouched.score).toBeLessThan(plain.score);
    });

    it("reads flipping between addresses as two places, and one move as a person moving", () => {
        let trail = risk.followAddress([], "10.0.0.1", 0);
        trail = risk.followAddress(trail, "10.0.0.2", 40_000);
        expect(risk.concurrentUse(trail, 40_000)).toBe(false);
        trail = risk.followAddress(trail, "10.0.0.1", 80_000);
        expect(risk.concurrentUse(trail, 80_000)).toBe(true);
        expect(risk.concurrentUse(trail, 80_000 + 10 * 60_000)).toBe(false);
    });
});

describe("device trust", () => {
    it("names the four states", () => {
        expect(risk.deviceTrustState(null, now)).toBe("new");
        expect(
            risk.deviceTrustState({ firstSeenAt: ago(60_000), sessions: 1, flaggedAt: null }, now)
        ).toBe("known");
        expect(
            risk.deviceTrustState(
                { firstSeenAt: ago(30 * 86_400_000), sessions: 5, flaggedAt: null },
                now
            )
        ).toBe("trusted");
        expect(
            risk.deviceTrustState(
                { firstSeenAt: ago(60_000), sessions: 1, flaggedAt: null },
                now,
                true
            )
        ).toBe("trusted");
        expect(
            risk.deviceTrustState(
                { firstSeenAt: ago(90 * 86_400_000), sessions: 9, flaggedAt: ago(86_400_000) },
                now
            )
        ).toBe("flagged");
    });

    it("never trusts a device it has no history of, even with a pass", () => {
        expect(risk.deviceTrustState(null, now, true)).toBe("new");
    });
});

describe("adaptive policy", () => {
    const base = {
        profile: null,
        accountMaxMinutes: 0,
        privateMode: false,
        device: "known" as const,
        level: "low" as const
    };

    it("gives a private-window sign-in 24 hours and never remembers it", () => {
        const policy = risk.riskSessionPolicy({ ...base, privateMode: true });
        expect(policy.sessionMinutes).toBe(24 * 60);
        expect(policy.remember).toBe(false);
        expect(policy.rememberMs).toBe(0);
        expect(policy.reasons[0]).toBe("private-mode");
    });

    it("gives a known device the standard 30 days", () => {
        const policy = risk.riskSessionPolicy(base);
        expect(policy.sessionMinutes).toBe(30 * 24 * 60);
        expect(policy.remember).toBe(true);
        expect(policy.reasons).toEqual(["default"]);
    });

    it("gives a new device a shorter session and no remembering", () => {
        const policy = risk.riskSessionPolicy({ ...base, device: "new" });
        expect(policy.sessionMinutes).toBe(7 * 24 * 60);
        expect(policy.remember).toBe(false);
    });

    it("shortens with the score, and the step-up with it", () => {
        expect(risk.riskSessionPolicy({ ...base, level: "elevated" }).stepUpFactor).toBe(0.5);
        const high = risk.riskSessionPolicy({ ...base, level: "high" });
        expect(high.sessionMinutes).toBe(24 * 60);
        expect(high.stepUpFactor).toBe(0.25);
    });

    it("is never looser than the security profile", () => {
        const since = new Date();
        const maximum = risk.riskSessionPolicy({ ...base, profile: { level: "maximum", since } });
        expect(maximum.sessionMinutes).toBe(12 * 60);
        expect(maximum.rememberMs).toBeLessThanOrEqual(12 * 60 * 60_000);
        expect(maximum.reasons[0]).toBe("profile");
        const reinforced = risk.riskSessionPolicy({
            ...base,
            profile: { level: "reinforced", since },
            privateMode: true
        });
        expect(reinforced.sessionMinutes).toBe(24 * 60);
        expect(risk.riskSessionPolicy({ ...base, accountMaxMinutes: 60 }).sessionMinutes).toBe(60);
    });

    it("only ever shortens a window or a ceiling", () => {
        expect(risk.riskAdjustedWindowMs(120_000, 0.5)).toBe(60_000);
        expect(risk.riskAdjustedWindowMs(120_000, 2)).toBe(120_000);
        expect(risk.riskAdjustedWindowMs(20_000, 0.25)).toBe(20_000);
        expect(risk.shorterCeiling(0, 60)).toBe(60);
        expect(risk.shorterCeiling(30, 60)).toBe(30);
        expect(risk.shorterCeiling(30, null)).toBe(30);
    });
});
