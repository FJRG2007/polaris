/**
 * The external sharing table.
 *
 * One setting reads the same matrix in every place that shares, so the matrix is
 * what is pinned: each kind of recipient against each level, spelled out rather
 * than derived, because a derived expectation would pass the day the table was
 * wrong in the same way.
 */

import { describe, expect, it } from "vitest";
import * as sharing from "../../src/external-sharing";

const ORG = "33333333-3333-4333-8333-333333333333";

describe("who each level lets in", () => {
    const table: Record<sharing.SharingAudience, Record<sharing.ExternalSharingLevel, boolean>> = {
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
                    sharing.sharingLevelAllows(
                        level as sharing.ExternalSharingLevel,
                        audience as sharing.SharingAudience
                    )
                ).toBe(expected);
            });
        }
    }

    it("never turns the roster away, at any level", () => {
        for (const level of ["anyone", "guests", "existing", "members"] as const) {
            expect(sharing.sharingLevelAllows(level, "member")).toBe(true);
        }
    });

    it("gets stricter, never looser, as the level closes", () => {
        const order: sharing.ExternalSharingLevel[] = ["anyone", "guests", "existing", "members"];
        for (const audience of Object.keys(table) as sharing.SharingAudience[]) {
            let open = true;
            for (const level of order) {
                const allowed = sharing.sharingLevelAllows(level, audience);
                // Once an audience is shut out it stays out at every stricter level.
                if (!open) expect(allowed).toBe(false);
                if (!allowed) open = false;
            }
        }
    });
});

describe("naming the audience", () => {
    it("reads a person's standing as the audience they are", () => {
        expect(sharing.audienceOfStanding("member")).toBe("member");
        expect(sharing.audienceOfStanding("guest")).toBe("guest");
        expect(sharing.audienceOfStanding("outside")).toBe("account");
    });

    it("splits a link by whether it asks for an account", () => {
        expect(sharing.audienceOfLink(true)).toBe("link_signed_in");
        expect(sharing.audienceOfLink(false)).toBe("link_anyone");
    });

    it("calls everybody but the roster outside", () => {
        expect(sharing.isOutsideAudience("member")).toBe(false);
        for (const audience of [
            "guest",
            "account",
            "invite",
            "link_signed_in",
            "link_anyone"
        ] as const) {
            expect(sharing.isOutsideAudience(audience)).toBe(true);
        }
    });
});

describe("the stored level", () => {
    it("is open when an organization never chose", () => {
        expect(sharing.DEFAULT_EXTERNAL_SHARING_LEVEL).toBe("anyone");
        expect(sharing.readExternalSharingLevel(null)).toBe("anyone");
        expect(sharing.readExternalSharingLevel(undefined)).toBe("anyone");
    });

    it("reads a known level back and never locks out on an unknown one", () => {
        expect(sharing.readExternalSharingLevel("members")).toBe("members");
        expect(sharing.readExternalSharingLevel("everyone-ever")).toBe("anyone");
    });

    it("refuses a level that is not one of the four", () => {
        expect(
            sharing.setExternalSharingSchema.safeParse({ orgId: ORG, level: "guests" }).success
        ).toBe(true);
        expect(
            sharing.setExternalSharingSchema.safeParse({ orgId: ORG, level: "nobody" }).success
        ).toBe(false);
        expect(
            sharing.setExternalSharingSchema.safeParse({ orgId: "x", level: "guests" }).success
        ).toBe(false);
    });
});

describe("what the share forms send", () => {
    const base = { connectionId: "conn-1", path: "demos", role: "viewer" as const };

    it("takes a person, a group or an organization by id", () => {
        for (const principalType of ["user", "group", "org"] as const) {
            expect(
                sharing.shareItemInputSchema.safeParse({ ...base, principalType, principalId: ORG })
                    .success
            ).toBe(true);
        }
    });

    it("refuses an unknown kind of recipient, an unknown role and a name instead of an id", () => {
        expect(
            sharing.shareItemInputSchema.safeParse({
                ...base,
                principalType: "team",
                principalId: ORG
            }).success
        ).toBe(false);
        expect(
            sharing.shareItemInputSchema.safeParse({
                ...base,
                role: "owner",
                principalType: "org",
                principalId: ORG
            }).success
        ).toBe(false);
        expect(
            sharing.shareItemInputSchema.safeParse({
                ...base,
                principalType: "org",
                principalId: "Acme"
            }).success
        ).toBe(false);
    });

    it("offers the contributor role beside viewer and editor", () => {
        const parsed = sharing.shareItemInputSchema.safeParse({
            ...base,
            role: "contributor",
            principalType: "org",
            principalId: ORG
        });
        expect(parsed.success).toBe(true);
    });

    it("normalizes an invited address to one stored form", () => {
        const parsed = sharing.inviteByEmailInputSchema.parse({
            ...base,
            email: "  Ana@Example.COM "
        });
        expect(parsed.email).toBe("ana@example.com");
        expect(
            sharing.inviteByEmailInputSchema.safeParse({ ...base, email: "not-an-address" }).success
        ).toBe(false);
    });

    it("does not look for an organization on one character", () => {
        expect(sharing.orgShareSearchSchema.safeParse({ query: "a" }).success).toBe(false);
        expect(sharing.orgShareSearchSchema.safeParse({ query: " a " }).success).toBe(false);
        expect(sharing.orgShareSearchSchema.safeParse({ query: "ac" }).success).toBe(true);
    });
});
