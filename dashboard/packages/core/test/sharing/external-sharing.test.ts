/**
 * The external sharing table.
 *
 * One setting reads the same matrix in every place that shares, so the matrix is
 * what is pinned: each kind of recipient against each level, spelled out rather
 * than derived, because a derived expectation would pass the day the table was
 * wrong in the same way.
 */

import { describe, expect, it } from "vitest";
import {
    audienceOfLink,
    audienceOfStanding,
    DEFAULT_EXTERNAL_SHARING_LEVEL,
    inviteByEmailInputSchema,
    isOutsideAudience,
    orgShareSearchSchema,
    readExternalSharingLevel,
    setExternalSharingSchema,
    shareItemInputSchema,
    sharingLevelAllows,
    type ExternalSharingLevel,
    type SharingAudience
} from "../../src/external-sharing";

const ORG = "33333333-3333-4333-8333-333333333333";

describe("who each level lets in", () => {
    const table: Record<SharingAudience, Record<ExternalSharingLevel, boolean>> = {
        member: { anyone: true, guests: true, existing: true, members: true },
        guest: { anyone: true, guests: true, existing: true, members: false },
        account: { anyone: true, guests: true, existing: false, members: false },
        invite: { anyone: true, guests: true, existing: false, members: false },
        link_signed_in: { anyone: true, guests: true, existing: false, members: false },
        link_anyone: { anyone: true, guests: false, existing: false, members: false }
    };

    for (const [audience, levels] of Object.entries(table)) {
        for (const [level, expected] of Object.entries(levels)) {
            it(`${audience} at "${level}" is ${expected ? "let in" : "refused"}`, () => {
                expect(
                    sharingLevelAllows(level as ExternalSharingLevel, audience as SharingAudience)
                ).toBe(expected);
            });
        }
    }

    it("never turns the roster away, at any level", () => {
        for (const level of ["anyone", "guests", "existing", "members"] as const) {
            expect(sharingLevelAllows(level, "member")).toBe(true);
        }
    });

    it("gets stricter, never looser, as the level closes", () => {
        const order: ExternalSharingLevel[] = ["anyone", "guests", "existing", "members"];
        for (const audience of Object.keys(table) as SharingAudience[]) {
            let open = true;
            for (const level of order) {
                const allowed = sharingLevelAllows(level, audience);
                // Once an audience is shut out it stays out at every stricter level.
                if (!open) expect(allowed).toBe(false);
                if (!allowed) open = false;
            }
        }
    });
});

describe("naming the audience", () => {
    it("reads a person's standing as the audience they are", () => {
        expect(audienceOfStanding("member")).toBe("member");
        expect(audienceOfStanding("guest")).toBe("guest");
        expect(audienceOfStanding("outside")).toBe("account");
    });

    it("splits a link by whether it asks for an account", () => {
        expect(audienceOfLink(true)).toBe("link_signed_in");
        expect(audienceOfLink(false)).toBe("link_anyone");
    });

    it("calls everybody but the roster outside", () => {
        expect(isOutsideAudience("member")).toBe(false);
        for (const audience of ["guest", "account", "invite", "link_signed_in", "link_anyone"] as const) {
            expect(isOutsideAudience(audience)).toBe(true);
        }
    });
});

describe("the stored level", () => {
    it("is open when an organization never chose", () => {
        expect(DEFAULT_EXTERNAL_SHARING_LEVEL).toBe("anyone");
        expect(readExternalSharingLevel(null)).toBe("anyone");
        expect(readExternalSharingLevel(undefined)).toBe("anyone");
    });

    it("reads a known level back and never locks out on an unknown one", () => {
        expect(readExternalSharingLevel("members")).toBe("members");
        expect(readExternalSharingLevel("everyone-ever")).toBe("anyone");
    });

    it("refuses a level that is not one of the four", () => {
        expect(setExternalSharingSchema.safeParse({ orgId: ORG, level: "guests" }).success).toBe(true);
        expect(setExternalSharingSchema.safeParse({ orgId: ORG, level: "nobody" }).success).toBe(false);
        expect(setExternalSharingSchema.safeParse({ orgId: "x", level: "guests" }).success).toBe(false);
    });
});

describe("what the share forms send", () => {
    const base = { connectionId: "conn-1", path: "demos", role: "viewer" as const };

    it("takes a person, a group or an organization by id", () => {
        for (const principalType of ["user", "group", "org"] as const) {
            expect(shareItemInputSchema.safeParse({ ...base, principalType, principalId: ORG }).success).toBe(true);
        }
    });

    it("refuses an unknown kind of recipient, an unknown role and a name instead of an id", () => {
        expect(shareItemInputSchema.safeParse({ ...base, principalType: "team", principalId: ORG }).success).toBe(false);
        expect(shareItemInputSchema.safeParse({ ...base, role: "owner", principalType: "org", principalId: ORG }).success).toBe(false);
        expect(shareItemInputSchema.safeParse({ ...base, principalType: "org", principalId: "Acme" }).success).toBe(false);
    });

    it("offers the contributor role beside viewer and editor", () => {
        const parsed = shareItemInputSchema.safeParse({ ...base, role: "contributor", principalType: "org", principalId: ORG });
        expect(parsed.success).toBe(true);
    });

    it("normalizes an invited address to one stored form", () => {
        const parsed = inviteByEmailInputSchema.parse({ ...base, email: "  Ana@Example.COM " });
        expect(parsed.email).toBe("ana@example.com");
        expect(inviteByEmailInputSchema.safeParse({ ...base, email: "not-an-address" }).success).toBe(false);
    });

    it("does not look for an organization on one character", () => {
        expect(orgShareSearchSchema.safeParse({ query: "a" }).success).toBe(false);
        expect(orgShareSearchSchema.safeParse({ query: " a " }).success).toBe(false);
        expect(orgShareSearchSchema.safeParse({ query: "ac" }).success).toBe(true);
    });
});
