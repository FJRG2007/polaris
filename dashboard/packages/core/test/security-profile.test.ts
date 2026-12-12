/**
 * The security profile rules: which profile an account is held to, which sessions
 * it binds, and the windows it shortens. A profile only ever tightens, and never
 * reaches back to a session opened before it was chosen.
 */

import { describe, expect, it } from "vitest";
import * as profiles from "../src/schemas/security-profile.js";

const since = new Date("2026-12-01T12:00:00.000Z");
const profile = (
    level: profiles.ActiveSecurityProfile["level"],
    at = since
): profiles.ActiveSecurityProfile => ({ level, since: at });

describe("the profiles", () => {
    it("never loosen a rule as they climb", () => {
        for (let index = 1; index < profiles.SECURITY_PROFILES.length; index++) {
            const looser = profiles.SECURITY_PROFILE_RULES[profiles.SECURITY_PROFILES[index - 1]!];
            const stricter = profiles.SECURITY_PROFILE_RULES[profiles.SECURITY_PROFILES[index]!];
            expect(stricter.trustedDeviceMs).toBeLessThanOrEqual(looser.trustedDeviceMs);
            expect(stricter.stepUpGrantMs).toBeLessThanOrEqual(looser.stepUpGrantMs);
            expect(stricter.reauthMs).toBeLessThanOrEqual(looser.reauthMs);
            if (looser.sessionMaxMinutes > 0) {
                expect(stricter.sessionMaxMinutes).toBeGreaterThan(0);
                expect(stricter.sessionMaxMinutes).toBeLessThanOrEqual(looser.sessionMaxMinutes);
            }
        }
    });

    it("ask for a passkey only at Maximum", () => {
        expect(
            profiles.SECURITY_PROFILES.filter(
                (level) => profiles.SECURITY_PROFILE_RULES[level].phishingResistant
            )
        ).toEqual(["maximum"]);
    });
});

describe("reading a stored profile", () => {
    it("reads a valid row", () => {
        expect(
            profiles.parseStoredSecurityProfile(
                JSON.stringify({ level: "reinforced", since: since.toISOString() })
            )
        ).toEqual(profile("reinforced"));
    });

    it("reads nothing, garbage or an unknown level as no profile", () => {
        expect(profiles.parseStoredSecurityProfile(null)).toBeNull();
        expect(profiles.parseStoredSecurityProfile("{not json")).toBeNull();
        expect(
            profiles.parseStoredSecurityProfile(
                JSON.stringify({ level: "paranoid", since: since.toISOString() })
            )
        ).toBeNull();
        expect(profiles.accountSecurityProfile("paranoid", since)).toBeNull();
        expect(profiles.accountSecurityProfile("basic", null)).toBeNull();
    });

    it("accepts only a known choice from a screen", () => {
        expect(profiles.securityProfileChoiceSchema.safeParse({ level: "off" }).success).toBe(true);
        expect(profiles.securityProfileChoiceSchema.safeParse({ level: "maximum" }).success).toBe(
            true
        );
        expect(profiles.securityProfileChoiceSchema.safeParse({ level: "max" }).success).toBe(
            false
        );
        expect(profiles.securityProfileChoiceSchema.safeParse({}).success).toBe(false);
    });
});

describe("the profile an account is held to", () => {
    it("is the stricter of the instance's and its own", () => {
        expect(profiles.strictestSecurityProfile(profile("basic"), profile("maximum"))?.level).toBe(
            "maximum"
        );
        expect(profiles.strictestSecurityProfile(profile("maximum"), profile("basic"))?.level).toBe(
            "maximum"
        );
        expect(profiles.strictestSecurityProfile(null, profile("reinforced"))?.level).toBe(
            "reinforced"
        );
        expect(profiles.strictestSecurityProfile(profile("basic"), null)?.level).toBe("basic");
        expect(profiles.strictestSecurityProfile(null, null)).toBeNull();
    });

    it("keeps the earlier moment on a tie", () => {
        const later = new Date(since.getTime() + 60_000);
        expect(
            profiles.strictestSecurityProfile(profile("basic", later), profile("basic"))?.since
        ).toEqual(since);
    });
});

describe("which sessions a profile binds", () => {
    it("binds a session opened once it was in force, never one opened before", () => {
        expect(
            profiles.securityProfileBindsSession(profile("maximum"), new Date(since.getTime() + 1))
        ).toBe(true);
        expect(profiles.securityProfileBindsSession(profile("maximum"), since)).toBe(true);
        expect(
            profiles.securityProfileBindsSession(profile("maximum"), new Date(since.getTime() - 1))
        ).toBe(false);
        expect(profiles.securityProfileBindsSession(null, new Date())).toBe(false);
    });
});

describe("the session ceiling", () => {
    const after = new Date(since.getTime() + 1000);
    const before = new Date(since.getTime() - 1000);

    it("adds the profile's ceiling to a session it binds", () => {
        expect(profiles.sessionCeilingMinutes(0, profile("maximum"), after)).toBe(12 * 60);
        expect(profiles.sessionCeilingMinutes(0, profile("reinforced"), after)).toBe(7 * 24 * 60);
    });

    it("leaves a session opened before the profile exactly as it was", () => {
        expect(profiles.sessionCeilingMinutes(0, profile("maximum"), before)).toBe(0);
        expect(profiles.sessionCeilingMinutes(90, profile("maximum"), before)).toBe(90);
    });

    it("keeps the account's own when it is shorter, and Basic adds none", () => {
        expect(profiles.sessionCeilingMinutes(60, profile("maximum"), after)).toBe(60);
        expect(profiles.sessionCeilingMinutes(0, profile("basic"), after)).toBe(0);
        expect(profiles.sessionCeilingMinutes(45, profile("basic"), after)).toBe(45);
    });
});

describe("a remembered browser", () => {
    const now = since.getTime() + 30 * 24 * 60 * 60 * 1000;

    it("outlives Maximum after twelve hours and Reinforced after seven days", () => {
        const answered = (hoursAgo: number) => new Date(now - hoursAgo * 60 * 60 * 1000);
        expect(profiles.trustedPassOutlived(profile("maximum"), answered(11), now)).toBe(false);
        expect(profiles.trustedPassOutlived(profile("maximum"), answered(13), now)).toBe(true);
        expect(profiles.trustedPassOutlived(profile("reinforced"), answered(6 * 24), now)).toBe(
            false
        );
        expect(profiles.trustedPassOutlived(profile("reinforced"), answered(8 * 24), now)).toBe(
            true
        );
    });

    it("is never cut short without a profile", () => {
        expect(profiles.trustedPassOutlived(null, new Date(0), now)).toBe(false);
    });
});

describe("the windows a profile shortens", () => {
    it("never lengthens the default", () => {
        expect(profiles.profileWindowMs(null, "stepUpGrantMs", 120_000)).toBe(120_000);
        expect(profiles.profileWindowMs(profile("maximum"), "stepUpGrantMs", 120_000)).toBe(60_000);
        expect(profiles.profileWindowMs(profile("basic"), "reauthMs", 60_000)).toBe(60_000);
        expect(profiles.profileWindowMs(profile("reinforced"), "reauthMs", 300_000)).toBe(180_000);
    });
});

describe("always asking for the second step", () => {
    it("leaves no remembered device a window, whatever the profile", () => {
        expect(profiles.rememberedDeviceMs(null, true)).toBe(0);
        expect(profiles.rememberedDeviceMs(profile("basic"), true)).toBe(0);
        expect(profiles.rememberedDeviceMs(profile("maximum"), false)).toBe(12 * 60 * 60 * 1000);
        expect(profiles.rememberedDeviceMs(null, false)).toBe(profiles.DEFAULT_TRUSTED_DEVICE_MS);
    });

    it("outlives every pass, even one remembered a second ago", () => {
        const now = since.getTime();
        const answered = new Date(now - 1000);
        expect(profiles.trustedPassOutlived(null, answered, now, true)).toBe(true);
        expect(profiles.trustedPassOutlived(profile("basic"), answered, now, true)).toBe(true);
        expect(profiles.trustedPassOutlived(profile("basic"), answered, now)).toBe(false);
        expect(profiles.trustedPassOutlived(null, answered, now)).toBe(false);
    });

    it('reads only an exact "true" as on', () => {
        expect(profiles.parseAlwaysAskSecondStep("true")).toBe(true);
        for (const value of [null, undefined, "", "false", "TRUE", "1"]) {
            expect(profiles.parseAlwaysAskSecondStep(value)).toBe(false);
        }
    });

    it("is optional in what the screens send", () => {
        expect(profiles.securityProfileChoiceSchema.safeParse({ level: "basic" }).success).toBe(
            true
        );
        expect(
            profiles.securityProfileChoiceSchema.safeParse({ level: "off", alwaysAsk: true })
                .success
        ).toBe(true);
        expect(
            profiles.securityProfileChoiceSchema.safeParse({ level: "basic", alwaysAsk: "yes" })
                .success
        ).toBe(false);
    });
});
