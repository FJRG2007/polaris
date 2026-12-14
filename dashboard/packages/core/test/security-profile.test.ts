/**
 * The security profile rules: which profile an account is held to, which sessions
 * it binds, and the windows it shortens. A profile only ever tightens, and never
 * reaches back to a session opened before it was chosen.
 */

import { describe, expect, it } from "vitest";
import * as profiles from "../src/schemas/security-profile.js";

const since = new Date("2026-12-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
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

    it("ask for a passkey from Maximum up", () => {
        expect(
            profiles.SECURITY_PROFILES.filter(
                (level) => profiles.SECURITY_PROFILE_RULES[level].phishingResistant
            )
        ).toEqual(["maximum", "hardened", "lockdown"]);
    });

    it("keep every stored key where it was, adding levels only above Maximum", () => {
        expect(profiles.SECURITY_PROFILES.slice(0, 3)).toEqual(["basic", "reinforced", "maximum"]);
        expect(profiles.securityProfileRank("lockdown")).toBeGreaterThan(
            profiles.securityProfileRank("hardened")
        );
        expect(profiles.securityProfileRank("hardened")).toBeGreaterThan(
            profiles.securityProfileRank("maximum")
        );
    });

    it("remember no device at the top, and turn advanced protection on there only", () => {
        expect(profiles.SECURITY_PROFILE_RULES.lockdown.trustedDeviceMs).toBe(0);
        expect(
            profiles.SECURITY_PROFILES.filter(
                (level) => profiles.SECURITY_PROFILE_RULES[level].advancedProtection
            )
        ).toEqual(["lockdown"]);
        expect(profiles.rememberedDeviceMs(profile("lockdown"), false)).toBe(0);
    });

    it("ask for a second factor at every preset", () => {
        for (const level of profiles.SECURITY_PROFILES) {
            expect(profiles.SECURITY_PROFILE_RULES[level].secondFactor).toBe(true);
        }
    });
});

describe("Custom", () => {
    const custom = (rules: Partial<profiles.SecurityProfileRules> = {}) => ({
        ...profiles.SECURITY_PROFILE_RULES.maximum,
        ...rules
    });
    const parse = (value: unknown) => profiles.customSecurityRulesSchema.safeParse(value).success;

    it("accepts every preset's own values, so it can start from any of them", () => {
        for (const level of profiles.SECURITY_PROFILES) {
            expect(parse(profiles.SECURITY_PROFILE_RULES[level])).toBe(true);
        }
        expect(parse(profiles.NO_PROFILE_RULES)).toBe(true);
    });

    it("refuses a window it does not offer, a missing rule and an unknown one", () => {
        expect(parse(custom({ trustedDeviceMs: 5 }))).toBe(false);
        expect(parse(custom({ trustedDeviceMs: -1 }))).toBe(false);
        expect(parse(custom({ sessionMaxMinutes: 10 * 365 * 24 * 60 }))).toBe(false);
        expect(parse(custom({ stepUpGrantMs: 10 * 60 * 1000 }))).toBe(false);
        expect(parse(custom({ reauthMs: 1.5 }))).toBe(false);
        const { reauthMs: _dropped, ...missing } = custom();
        expect(parse(missing)).toBe(false);
        expect(parse({ ...custom(), extra: true })).toBe(false);
    });

    it("needs the passkey requirement for advanced protection", () => {
        expect(parse(custom({ advancedProtection: true, phishingResistant: false }))).toBe(false);
        expect(parse(custom({ advancedProtection: true, phishingResistant: true }))).toBe(true);
    });

    it("is sent with its rules, and only Custom is", () => {
        const choice = (value: unknown) =>
            profiles.accountSecurityProfileChoiceSchema.safeParse(value).success;
        expect(choice({ level: "custom", rules: custom() })).toBe(true);
        expect(choice({ level: "custom" })).toBe(false);
        expect(choice({ level: "basic", rules: custom() })).toBe(false);
        expect(choice({ level: "lockdown" })).toBe(true);
        // The instance's screen never takes Custom.
        expect(profiles.securityProfileChoiceSchema.safeParse({ level: "custom" }).success).toBe(
            false
        );
    });

    it("reads back from the account's columns, and unreadable rules read as none", () => {
        expect(profiles.accountSecurityProfile("custom", since, custom())).toEqual({
            level: "custom",
            since,
            rules: custom()
        });
        expect(profiles.accountSecurityProfile("custom", since, { nope: 1 })).toBeNull();
        expect(profiles.accountSecurityProfile("custom", since, null)).toBeNull();
    });

    it("is held rule by rule to the instance's profile", () => {
        const loose = custom({
            trustedDeviceMs: 30 * 24 * 60 * 60 * 1000,
            sessionMaxMinutes: 0,
            phishingResistant: false,
            stepUpGrantMs: 30_000
        });
        const held = profiles.strictestSecurityProfile(profile("reinforced"), {
            level: "custom",
            since,
            rules: loose
        });
        expect(held?.level).toBe("custom");
        expect(profiles.securityProfileRules(held!)).toEqual({
            ...loose,
            trustedDeviceMs: profiles.SECURITY_PROFILE_RULES.reinforced.trustedDeviceMs,
            sessionMaxMinutes: profiles.SECURITY_PROFILE_RULES.reinforced.sessionMaxMinutes
        });
    });

    it("names exactly the rules looser than a floor", () => {
        const floor = profiles.securityProfileFloor(profile("maximum"), { alwaysAsk: true });
        expect(floor.trustedDeviceMs).toBe(0);
        expect(
            profiles.looserRuleKeys(
                custom({ trustedDeviceMs: 3_600_000, sessionMaxMinutes: 0 }),
                floor
            )
        ).toEqual(["trustedDeviceMs", "sessionMaxMinutes"]);
        expect(profiles.looserRuleKeys(custom({ trustedDeviceMs: 0 }), floor)).toEqual([]);
        expect(
            profiles.securityProfileFloor(null, { secondFactor: true, phishingResistant: true })
        ).toEqual({ ...profiles.NO_PROFILE_RULES, secondFactor: true, phishingResistant: true });
    });

    it("never remembers a device when its window is 0", () => {
        const never = { level: "custom" as const, since, rules: custom({ trustedDeviceMs: 0 }) };
        expect(profiles.rememberedDeviceMs(never, false)).toBe(0);
        expect(profiles.trustedPassOutlived(never, new Date(), Date.now())).toBe(true);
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

    it("holds a session to each side of a Custom merge from that side's own moment", () => {
        const march = new Date(since.getTime() + 90 * 24 * HOUR);
        const custom = {
            level: "custom" as const,
            since: march,
            rules: { ...profiles.SECURITY_PROFILE_RULES.basic, sessionMaxMinutes: 60 }
        };
        const merged = profiles.strictestSecurityProfile(profile("maximum"), custom);
        const february = new Date(since.getTime() + 60 * 24 * HOUR);
        const april = new Date(march.getTime() + 30 * 24 * HOUR);
        const before = new Date(since.getTime() - 1);

        expect(profiles.securityProfileBindsSession(merged, february)).toBe(true);
        expect(profiles.securityProfileForSession(merged, february)?.level).toBe("maximum");
        expect(profiles.sessionCeilingMinutes(0, merged, february)).toBe(12 * 60);
        expect(profiles.sessionCeilingMinutes(0, merged, april)).toBe(60);
        expect(
            profiles.securityProfileRules(profiles.securityProfileForSession(merged, april)!)
                .phishingResistant
        ).toBe(true);
        expect(profiles.securityProfileBindsSession(merged, before)).toBe(false);
    });

    it("never reaches back with an instance profile chosen after the account's Custom", () => {
        const custom = {
            level: "custom" as const,
            since,
            rules: { ...profiles.SECURITY_PROFILE_RULES.basic }
        };
        const later = new Date(since.getTime() + 24 * HOUR);
        const merged = profiles.strictestSecurityProfile(profile("lockdown", later), custom);
        const between = new Date(since.getTime() + HOUR);
        const bound = profiles.securityProfileForSession(merged, between)!;

        expect(profiles.securityProfileRules(bound).phishingResistant).toBe(false);
        expect(profiles.sessionCeilingMinutes(0, merged, between)).toBe(0);
        expect(profiles.sessionCeilingMinutes(0, merged, later)).toBe(4 * 60);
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

    it("outlives Lockdown at once, even a pass minted a moment ago", () => {
        expect(profiles.trustedPassOutlived(profile("lockdown"), new Date(now), now)).toBe(true);
        expect(profiles.trustedPassOutlived(profile("lockdown"), new Date(now - 1), now)).toBe(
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

describe("new sign-ins as one rule", () => {
    const base = profiles.NO_PROFILE_RULES;

    it("reads three levels from the two stored rules", () => {
        expect(profiles.newSignInLevel(base)).toBe("any");
        expect(profiles.newSignInLevel({ ...base, phishingResistant: true })).toBe("passkey");
        expect(
            profiles.newSignInLevel({ ...base, phishingResistant: true, advancedProtection: true })
        ).toBe("advanced");
        expect(profiles.newSignInLevel(profiles.SECURITY_PROFILE_RULES.lockdown)).toBe("advanced");
        expect(profiles.newSignInLevel(profiles.SECURITY_PROFILE_RULES.maximum)).toBe("passkey");
    });

    it("writes each level back to rules the Custom schema accepts", () => {
        for (const level of profiles.NEW_SIGN_IN_LEVELS) {
            const rules = profiles.withNewSignInLevel(profiles.SECURITY_PROFILE_RULES.basic, level);
            expect(profiles.newSignInLevel(rules)).toBe(level);
            expect(profiles.customSecurityRulesSchema.safeParse(rules).success).toBe(true);
        }
    });
});

describe("leaving a passkey requirement", () => {
    it("keeps the second step the passkey was covering", () => {
        const rules = {
            ...profiles.NO_PROFILE_RULES,
            secondFactor: false,
            phishingResistant: true,
            advancedProtection: true
        };
        expect(profiles.withNewSignInLevel(rules, "any").secondFactor).toBe(true);
        expect(profiles.withNewSignInLevel(profiles.NO_PROFILE_RULES, "any").secondFactor).toBe(
            profiles.NO_PROFILE_RULES.secondFactor
        );
    });
});

describe("what the account screen shows as chosen", () => {
    const since = new Date("2026-01-01T00:00:00Z");
    const floor = profiles.NO_PROFILE_RULES;

    it("keeps a preset as it is", () => {
        const view = profiles.accountProfileView({
            profile: { level: "maximum", since },
            floor,
            enrolled: false,
            ownAlwaysAsk: false
        });
        expect(view).toEqual({ level: "maximum", rules: profiles.SECURITY_PROFILE_RULES.maximum });
    });

    it("shows no profile as Custom with the floor's rules", () => {
        const demanded = { ...floor, secondFactor: true };
        expect(
            profiles.accountProfileView({
                profile: null,
                floor: demanded,
                enrolled: false,
                ownAlwaysAsk: false
            })
        ).toEqual({ level: "custom", rules: demanded });
    });

    it("folds an own 'always ask' into Custom as never remembering", () => {
        const view = profiles.accountProfileView({
            profile: { level: "basic", since },
            floor,
            enrolled: false,
            ownAlwaysAsk: true
        });
        expect(view.level).toBe("custom");
        expect(view.rules).toEqual({
            ...profiles.SECURITY_PROFILE_RULES.basic,
            trustedDeviceMs: 0
        });
        expect(
            profiles.rememberedDeviceMs({ level: "custom", since, rules: view.rules }, false)
        ).toBe(0);
    });

    it("leaves Lockdown as Lockdown, since it already remembers nothing", () => {
        expect(
            profiles.accountProfileView({
                profile: { level: "lockdown", since },
                floor,
                enrolled: true,
                ownAlwaysAsk: true
            }).level
        ).toBe("lockdown");
    });

    it("folds an own enrollment into Custom at the top level of new sign-ins", () => {
        const view = profiles.accountProfileView({
            profile: { level: "reinforced", since },
            floor,
            enrolled: true,
            ownAlwaysAsk: false
        });
        expect(view.level).toBe("custom");
        expect(profiles.newSignInLevel(view.rules)).toBe("advanced");
        expect(profiles.customSecurityRulesSchema.safeParse(view.rules).success).toBe(true);
    });
});
