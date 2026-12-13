import { describe, expect, it } from "vitest";
import { claimInviteSchema } from "./schemas/auth.js";
import {
    emailLocked,
    invitePresetSchema,
    isEmptyPreset,
    lockedFieldChanged,
    orgInvitePresetSchema,
    parseInvitePreset,
    storedPreset
} from "./schemas/invite-preset.js";

const preset = (input: unknown) => invitePresetSchema.parse(input);

describe("invitePresetSchema", () => {
    it("normalizes prefilled values the way the sign-up form does", () => {
        const parsed = preset({
            profile: { name: { value: "  ada   lovelace ", locked: true }, username: { value: " Ada_L " } }
        });
        expect(parsed.profile.name).toEqual({ value: "Ada Lovelace", locked: true });
        expect(parsed.profile.username).toEqual({ value: "ada_l", locked: false });
    });

    it("refuses a username the sign-up would refuse", () => {
        expect(invitePresetSchema.safeParse({ profile: { username: { value: "a b" } } }).success).toBe(false);
    });

    it("refuses one permission or one thing named twice", () => {
        expect(
            invitePresetSchema.safeParse({
                orgPermissions: [
                    { permission: "people.manage", effect: "allow" },
                    { permission: "people.manage", effect: "deny" }
                ]
            }).success
        ).toBe(false);
        const grant = { subject: "task.space", subjectId: "s-1", capability: "view" };
        expect(invitePresetSchema.safeParse({ grants: [grant, grant] }).success).toBe(false);
    });

    it("refuses an organization permission nobody can override", () => {
        expect(
            invitePresetSchema.safeParse({ orgPermissions: [{ permission: "org.read", effect: "allow" }] }).success
        ).toBe(false);
    });

    it("keeps the profile and instance permissions out of an organization invitation", () => {
        const parsed = orgInvitePresetSchema.parse({
            orgPermissions: [{ permission: "people.manage", effect: "allow" }],
            profile: { name: { value: "Ada" } },
            permissions: [{ permission: "chat.use", effect: "allow" }]
        });
        expect(parsed.profile).toEqual({});
        expect(parsed.permissions).toEqual([]);
        expect(parsed.orgPermissions).toHaveLength(1);
    });
});

describe("stored presets", () => {
    it("stores a preset that sets up nothing as no preset", () => {
        expect(storedPreset(preset({}))).toBeNull();
        expect(storedPreset(preset({ profile: { email: { locked: true } } }))).toBeNull();
        expect(isEmptyPreset(preset({ profile: { email: { locked: false } } }))).toBe(false);
    });

    it("reads back what it stored, and nothing from a value nobody can read", () => {
        const written = preset({ profile: { name: { value: "Ada" } } });
        expect(parseInvitePreset(storedPreset(written))).toEqual(written);
        expect(parseInvitePreset("{not json")).toBeNull();
        expect(parseInvitePreset(JSON.stringify({ grants: "everything" }))).toBeNull();
        expect(parseInvitePreset(null)).toBeNull();
    });
});

describe("lockedFieldChanged", () => {
    const locked = preset({
        profile: { name: { value: "Ada Lovelace", locked: true }, username: { value: "ada", locked: true } }
    });

    it("lets every field through that still holds what was set", () => {
        expect(lockedFieldChanged(locked, "ada@example.com", { name: "Ada Lovelace", username: "ada" })).toBeNull();
    });

    it("names the locked field that changed", () => {
        expect(lockedFieldChanged(locked, "ada@example.com", { name: "Grace", username: "ada" })).toBe("name");
        expect(lockedFieldChanged(locked, "ada@example.com", { name: "Ada Lovelace", username: "grace" })).toBe(
            "username"
        );
    });

    it("lets an unlocked field change", () => {
        const open = preset({ profile: { name: { value: "Ada", locked: false } } });
        expect(lockedFieldChanged(open, "ada@example.com", { name: "Grace", username: "grace" })).toBeNull();
    });

    it("keeps the invited address unless the inviter opened it, with or without a preset", () => {
        const changed = { name: "Ada", username: "ada", email: "other@example.com" };
        expect(lockedFieldChanged(null, "ada@example.com", changed)).toBe("email");
        expect(lockedFieldChanged(locked, "ada@example.com", { ...changed, name: "Ada Lovelace" })).toBe("email");
        expect(lockedFieldChanged(null, "ada@example.com", { ...changed, email: " ADA@example.com" })).toBeNull();
        const open = preset({ profile: { email: { locked: false } } });
        expect(emailLocked(open)).toBe(false);
        expect(lockedFieldChanged(open, "ada@example.com", changed)).toBeNull();
    });
});

describe("claimInviteSchema email", () => {
    const base = { name: "Ada", username: "ada", password: "correct horse battery", token: "t" };

    it("defaults to the invited address and lowercases another", () => {
        expect(claimInviteSchema.parse(base).email).toBe("");
        expect(claimInviteSchema.parse({ ...base, email: " Ada@Example.COM " }).email).toBe("ada@example.com");
    });

    it("refuses an address that is not one", () => {
        expect(claimInviteSchema.safeParse({ ...base, email: "nope" }).success).toBe(false);
    });
});
