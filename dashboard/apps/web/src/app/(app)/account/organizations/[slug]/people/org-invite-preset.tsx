"use client";

/**
 * What an organization invitation sets up beyond its role - permissions on top
 * of it, grouped by app as the role editor groups them, and things of the
 * organization's handed over on arrival - and the dialog that changes a pending
 * invitation. Built from the shared preset pieces and the member sheet's own
 * catalog, so an invitation reads exactly like the member it will become.
 */

import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import type { Section } from "@/lib/permission-sections";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useOrgPermissionSections, type AppOrgPermissionView } from "../org-permission-catalog";
import { editOrgInviteAction, findOrgThingsAction } from "@/app/(app)/account/organizations/actions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import {
    PresetGrantsField,
    PresetOverrideSections,
    draftPreset,
    presetDraft,
    type PresetDraft,
    type PresetPermissionItem
} from "@/components/invite-preset";

/** A role as the invite dialogs offer it, with what it carries. */
export interface PresetRoleOption {
    readonly slug: string;
    readonly name: string;
    readonly permissions?: readonly string[];
}

/** What an organization invitation sends of a draft: its permissions and things. */
export function orgPresetOf(draft: PresetDraft): { orgPermissions: PresetDraft["orgPermissions"]; grants: PresetDraft["grants"] } {
    const { orgPermissions, grants } = draftPreset(draft);
    return { orgPermissions, grants };
}

export function OrgInvitePresetEditor({
    orgId,
    role,
    roles,
    listed,
    appPermissions,
    value,
    onChange
}: {
    orgId: string;
    role: string;
    roles: readonly PresetRoleOption[];
    listed: readonly string[];
    appPermissions: readonly AppOrgPermissionView[];
    value: PresetDraft;
    onChange: (next: PresetDraft) => void;
}) {
    const t = useTranslations("accountOrgs");
    const tc = useTranslations("common");
    const catalog = useOrgPermissionSections(
        useMemo(() => new Set(listed.filter((permission) => permission !== "org.read")), [listed]),
        appPermissions
    );
    const rolePermissions = useMemo(
        () => roles.find((entry) => entry.slug === role)?.permissions ?? core.ORG_SYSTEM_ROLES[role]?.permissions ?? [],
        [roles, role]
    );
    const sections = useMemo(
        (): Section<PresetPermissionItem>[] =>
            catalog.map((section) => ({
                ...section,
                items: section.items.map((item) => ({
                    ...item,
                    inherited: core.hasOrgPermission(rolePermissions, item.id as core.OrgPermission)
                }))
            })),
        [catalog, rolePermissions]
    );
    const search = useCallback((term: string) => findOrgThingsAction(orgId, term), [orgId]);

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <div>
                    <p className={settingType.body}>{t("people.invite.preset.permissionsTitle")}</p>
                    <p className={settingType.hint}>{t("people.invite.preset.permissionsHint")}</p>
                </div>
                <PresetOverrideSections
                    sections={sections}
                    storageKey="org.invite.permissions"
                    value={value.orgPermissions}
                    onChange={(orgPermissions) => onChange({ ...value, orgPermissions })}
                    words={{
                        onlyOverridden: t("people.member.permissions.onlyOverridden"),
                        overriddenCount: (count) => t("people.member.permissions.overriddenCount", { count }),
                        reset: t("people.member.permissions.reset"),
                        roleAllows: t("people.member.permissions.roleAllows"),
                        roleDoesNot: t("people.member.permissions.roleDoesNot"),
                        inherit: t("people.member.permissions.inherit"),
                        inheritTitle: t("people.member.permissions.inheritTitle"),
                        allow: t("people.member.permissions.allow"),
                        allowTitle: t("people.member.permissions.allowTitle"),
                        deny: t("people.member.permissions.deny"),
                        denyTitle: t("people.member.permissions.denyTitle"),
                        label: (label) => t("people.member.permissions.label", { label })
                    }}
                />
            </div>
            <div className="flex flex-col gap-2">
                <div>
                    <p className={settingType.body}>{tc("invitePreset.grantsTitle")}</p>
                    <p className={settingType.hint}>{t("people.invite.preset.grantsHint")}</p>
                </div>
                <PresetGrantsField value={value.grants} search={search} onChange={(grants) => onChange({ ...value, grants })} />
            </div>
        </div>
    );
}

/** A pending invitation, as the edit dialog changes it. */
export interface EditableOrgInvite {
    readonly kind: "account" | "email";
    readonly id: string;
    /** Who it is for, as the waiting list names them. */
    readonly label: string;
    readonly role: string;
    readonly preset: core.InvitePreset | null;
}

/** Change the role and what accepting sets up, while nobody has answered. */
export function EditOrgInviteDialog({
    orgId,
    invite,
    roles,
    listed,
    appPermissions,
    onClose
}: {
    orgId: string;
    invite: EditableOrgInvite;
    roles: readonly PresetRoleOption[];
    listed: readonly string[];
    appPermissions: readonly AppOrgPermissionView[];
    onClose: () => void;
}) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const toast = useToast();
    const [role, setRole] = useState(invite.role);
    const [draft, setDraft] = useState<PresetDraft>(() => presetDraft(invite.preset));
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const preset = orgPresetOf(draft);
    const valid = core.orgInvitePresetSchema.safeParse(preset).success;

    const save = async () => {
        if (!valid) return;
        setSaving(true);
        setError("");
        const result = await editOrgInviteAction(orgId, invite.kind, invite.id, { role, preset }).catch(() => ({
            error: t("errors.invite")
        }));
        setSaving(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        toast.show({ title: t("people.invite.preset.saved", { name: invite.label }) });
        router.refresh();
        onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("people.invite.preset.editTitle", { name: invite.label })}</DialogTitle>
                    <DialogDescription>{t("people.invite.preset.editHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <Select
                        value={role}
                        options={roles.map((entry) => ({ value: entry.slug, label: entry.name }))}
                        aria-label={t("form.role")}
                        className="h-9"
                        onValueChange={setRole}
                    />
                    <OrgInvitePresetEditor
                        orgId={orgId}
                        role={role}
                        roles={roles}
                        listed={listed}
                        appPermissions={appPermissions}
                        value={draft}
                        onChange={setDraft}
                    />
                    {error ? (
                        <p role="alert" className={cn(settingType.error)}>
                            {error}
                        </p>
                    ) : null}
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("people.invite.cancel")}
                        </Button>
                        <Button type="button" disabled={saving || !valid} onClick={() => void save()}>
                            {t("people.invite.preset.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
