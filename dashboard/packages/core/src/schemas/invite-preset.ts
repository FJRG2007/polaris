/**
 * What an invitation sets up before the account or the membership exists: the
 * profile the sign-up form starts from, the permissions on top of the role, and
 * the things the person is handed on arrival.
 *
 * One shape for both kinds of invitation. An instance invite (the sign-up link)
 * uses the profile, the instance permissions and the grants; an organization
 * invitation uses the organization permissions and the grants. Stored as JSON
 * on the invitation row, so it is validated on the way in AND on the way out: a
 * value nobody can read sets up nothing rather than something nobody chose.
 *
 * Everything here is only an intention until it is accepted. The accept
 * resolves it again against what the inviter still holds, so an invitation is
 * never a way to hand out reach somebody has since lost.
 */

import { z } from "zod";
import { PERMISSIONS } from "../permissions.js";
import { permissionSchema } from "./permission.js";
import { createInviteSchema, personNameField, roleNameField, usernameField } from "./auth.js";
import { normalizeContactEmail } from "../identity-address.js";
import { orgInviteSchema, orgOverrideSchema, orgRoleSlugField, ORG_OVERRIDE_EFFECTS } from "./organizations.js";

/** How many things one invitation may hand out. A preset is a starting point,
 *  not a bulk import: more than this is a team or a role. */
export const MAX_PRESET_GRANTS = 25;

/** The profile fields an instance invite can fill in ahead of time. */
export const PRESET_PROFILE_FIELDS = ["name", "username", "email"] as const;
export type PresetProfileField = (typeof PRESET_PROFILE_FIELDS)[number];

/** A prefilled value and whether the invitee may change it. */
function lockable<T extends z.ZodTypeAny>(field: T) {
    return z.object({ value: field, locked: z.boolean().default(false) });
}

/**
 * The profile a sign-up starts from. The address is the invitation's own, so
 * only whether it may be changed is said here; absent means it may not, which
 * is how every invitation behaved before presets existed.
 */
export const inviteProfilePresetSchema = z.object({
    name: lockable(personNameField).optional(),
    username: lockable(usernameField).optional(),
    email: z.object({ locked: z.boolean().default(true) }).optional()
});

export type InviteProfilePreset = z.infer<typeof inviteProfilePresetSchema>;

/** One instance permission switched on or off on top of the role. */
export const presetPermissionSchema = z.object({
    permission: permissionSchema,
    effect: z.enum(ORG_OVERRIDE_EFFECTS)
});

/** One organization permission switched on or off on top of the org role -
 *  the same keys a member's own override takes. */
export const presetOrgPermissionSchema = orgOverrideSchema.extend({
    effect: z.enum(ORG_OVERRIDE_EFFECTS)
});

/**
 * One thing the person is handed on arrival: the same subject, id and
 * capability a share dialog writes. The name is what the inviter saw when they
 * picked it, kept only so the invites list can say what it is.
 */
export const presetGrantSchema = z.object({
    subject: z.string().trim().min(1).max(80),
    subjectId: z.string().trim().min(1).max(200),
    capability: z.string().trim().min(1).max(40),
    name: z.string().trim().max(200).default("")
});

export type PresetGrant = z.infer<typeof presetGrantSchema>;

const presetFields = {
    profile: inviteProfilePresetSchema.default({}),
    permissions: z.array(presetPermissionSchema).max(PERMISSIONS.length + 512).default([]),
    orgPermissions: z.array(presetOrgPermissionSchema).max(512).default([]),
    grants: z.array(presetGrantSchema).max(MAX_PRESET_GRANTS, `At most ${MAX_PRESET_GRANTS} things`).default([])
};

/** One key or one thing named twice is two answers to one question. */
function refuseRepeats(
    preset: { permissions: { permission: string }[]; orgPermissions: { permission: string }[]; grants: PresetGrant[] },
    ctx: z.RefinementCtx
): void {
    const repeated = (keys: string[]) => new Set(keys).size !== keys.length;
    if (repeated(preset.permissions.map((one) => one.permission))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "A permission is listed twice" });
    }
    if (repeated(preset.orgPermissions.map((one) => one.permission))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["orgPermissions"], message: "A permission is listed twice" });
    }
    if (repeated(preset.grants.map((one) => `${one.subject}:${one.subjectId}`))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["grants"], message: "That is already on the list" });
    }
}

/** Everything an instance invite can set up. */
export const invitePresetSchema = z.object(presetFields).superRefine(refuseRepeats);

export type InvitePreset = z.infer<typeof invitePresetSchema>;

/** What an organization invitation can set up: its permissions and its things.
 *  The profile and the instance permissions are not the organization's to set. */
export const orgInvitePresetSchema = z
    .object({ orgPermissions: presetFields.orgPermissions, grants: presetFields.grants })
    .transform((preset) => ({ ...preset, profile: {}, permissions: [] }))
    .superRefine(refuseRepeats);

export type OrgInvitePreset = z.infer<typeof orgInvitePresetSchema>;

/** Read a stored preset back. Anything unreadable sets up nothing. */
export function parseInvitePreset(raw: string | null | undefined): InvitePreset | null {
    if (!raw) return null;
    try {
        const parsed = invitePresetSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Whether a preset sets up nothing at all, so it is stored as no preset. */
export function isEmptyPreset(preset: InvitePreset | null | undefined): boolean {
    if (!preset) return true;
    const profile = preset.profile;
    return (
        !profile.name &&
        !profile.username &&
        (profile.email === undefined || profile.email.locked) &&
        preset.permissions.length === 0 &&
        preset.orgPermissions.length === 0 &&
        preset.grants.length === 0
    );
}

/** The stored form: null for a preset that sets up nothing, so an invitation
 *  without one reads exactly as every invitation did before. */
export function storedPreset(preset: InvitePreset | null | undefined): string | null {
    return preset && !isEmptyPreset(preset) ? JSON.stringify(preset) : null;
}

/** Whether the invitee may change the address the invitation was sent to. */
export function emailLocked(preset: InvitePreset | null | undefined): boolean {
    return preset?.profile.email?.locked ?? true;
}

/**
 * The first locked field the sign-up changed, or null when every locked field
 * still holds what the inviter set. Values are compared in their stored form,
 * so "ada " and "Ada" are the same name and "ADA@x.org" the same address.
 */
export function lockedFieldChanged(
    preset: InvitePreset | null | undefined,
    invitedEmail: string,
    submitted: { name: string; username: string; email?: string | null }
): PresetProfileField | null {
    if (!preset) {
        return submitted.email && normalizeContactEmail(submitted.email) !== normalizeContactEmail(invitedEmail)
            ? "email"
            : null;
    }
    const profile = preset.profile;
    if (profile.name?.locked && profile.name.value !== submitted.name) return "name";
    if (profile.username?.locked && profile.username.value !== submitted.username) return "username";
    if (
        emailLocked(preset) &&
        submitted.email &&
        normalizeContactEmail(submitted.email) !== normalizeContactEmail(invitedEmail)
    ) {
        return "email";
    }
    return null;
}

/** Creating an instance invite, with what it sets up. */
export const createPresetInviteSchema = createInviteSchema.extend({ preset: invitePresetSchema.optional() });

export type CreatePresetInviteInput = z.infer<typeof createPresetInviteSchema>;

/** Changing an instance invite nobody has accepted yet: the role it hands out
 *  and what it sets up. The address and how it travels are the link itself. */
export const editInviteSchema = z.object({ role: roleNameField, preset: invitePresetSchema });

export type EditInviteInput = z.infer<typeof editInviteSchema>;

/** Asking somebody to join an organization, with what the invitation sets up. */
export const orgPresetInviteSchema = orgInviteSchema.extend({ preset: orgInvitePresetSchema.optional() });

/** Changing an organization invitation nobody has answered yet. */
export const editOrgInviteSchema = z.object({ role: orgRoleSlugField, preset: orgInvitePresetSchema });

export type EditOrgInviteInput = z.infer<typeof editOrgInviteSchema>;
