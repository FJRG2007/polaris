/**
 * The Security page's recommendations: each one appears exactly when there is
 * something to do, and a well-kept account gets none.
 */

import { describe, expect, it } from "vitest";
import { securityRecommendations, STALE_SESSION_DAYS } from "@/lib/security-recommendations";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const KEPT = {
    sessions: [{ current: true, lastSeenAt: new Date(NOW).toISOString() }],
    passkeys: 2,
    twoFactorEnabled: true,
    backupCodesRemaining: 8,
    hasSuccessor: true,
    advancedEnrolled: true,
    advancedMinPasskeys: 2,
    now: NOW
};

describe("security recommendations", () => {
    it("are empty for an account with nothing left to do", () => {
        expect(securityRecommendations(KEPT)).toEqual([]);
    });

    it("count the other devices quiet for a month, never this one", () => {
        const old = new Date(NOW - STALE_SESSION_DAYS * DAY).toISOString();
        const recent = new Date(NOW - (STALE_SESSION_DAYS - 1) * DAY).toISOString();
        const list = securityRecommendations({
            ...KEPT,
            sessions: [
                { current: true, lastSeenAt: old },
                { current: false, lastSeenAt: old },
                { current: false, lastSeenAt: old },
                { current: false, lastSeenAt: recent }
            ]
        });
        expect(list).toEqual([{ kind: "stale-sessions", href: "/account/sessions", count: 2 }]);
    });

    it("ask for a passkey and a second step on an account with neither", () => {
        const kinds = securityRecommendations({
            ...KEPT,
            passkeys: 0,
            twoFactorEnabled: false,
            advancedEnrolled: false
        }).map((item) => item.kind);
        expect(kinds).toEqual(["second-factor", "passkey"]);
    });

    it("ask for new backup codes only when the second step is on and they are spent", () => {
        expect(
            securityRecommendations({ ...KEPT, backupCodesRemaining: 0 }).map((item) => item.kind)
        ).toEqual(["backup-codes"]);
        expect(
            securityRecommendations({ ...KEPT, twoFactorEnabled: false, backupCodesRemaining: 0 })
        ).toEqual([]);
    });

    it("suggest advanced protection only once the account has the passkeys it needs", () => {
        expect(
            securityRecommendations({ ...KEPT, advancedEnrolled: false }).map((item) => item.kind)
        ).toEqual(["advanced"]);
        expect(
            securityRecommendations({ ...KEPT, advancedEnrolled: false, passkeys: 1 }).map(
                (item) => item.kind
            )
        ).toEqual([]);
    });

    it("suggest a successor while none is named", () => {
        expect(
            securityRecommendations({ ...KEPT, hasSuccessor: false }).map((item) => item.kind)
        ).toEqual(["successor"]);
    });
});
