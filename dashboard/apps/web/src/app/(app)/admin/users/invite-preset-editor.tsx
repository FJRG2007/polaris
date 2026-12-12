"use client";

/**
 * What an instance invite sets up before the account exists: the profile the
 * sign-up form starts from (and which of it is locked), capabilities on top of
 * the role, and things handed over on arrival. Built from the shared preset
 * pieces, so it reads like a person's own capabilities and a member's sheet.
 */

import * as core from "@polaris/core";
import type { ZodTypeAny } from "zod";
import { Skeleton, Switch, settingType } from "@polaris/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { areaLabel, permissionLabel } from "@/lib/permission-labels";
import { groupByArea, type Section } from "@/lib/permission-sections";
import { validationMessage } from "@/components/i18n/validation-message";
import {
    LockableField,
    PresetGrantsField,
    PresetOverrideSections,
    type PresetDraft,
    type PresetPermissionItem
} from "@/components/invite-preset";
import { findInviteThingsAction, inviteCapabilitiesAction, type InviteCapability } from "./actions";

/** The first problem with a prefilled value, worded; null for blank or fine. */
function fieldIssue(field: ZodTypeAny, value: string): string | undefined {
    if (value.trim() === "") return undefined;
    const parsed = field.safeParse(value);
    return parsed.success ? undefined : parsed.error.issues[0]?.message;
}

/** Whether a draft's prefilled values are ones the server will take. */
export function presetDraftValid(draft: PresetDraft): boolean {
    return !fieldIssue(core.personNameField, draft.name.value) && !fieldIssue(core.usernameField, draft.username.value);
}

export function InvitePresetEditor({
    role,
    value,
    onChange
}: {
    role: string;
    value: PresetDraft;
    onChange: (next: PresetDraft) => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const tv = useTranslations("validation");
    const [capabilities, setCapabilities] = useState<readonly InviteCapability[] | null>(null);
    const [loadError, setLoadError] = useState("");

    useEffect(() => {
        let live = true;
        setCapabilities(null);
        void inviteCapabilitiesAction(role)
            .catch(() => ({ error: t("users.errors.invalidInput"), capabilities: undefined }))
            .then((result) => {
                if (!live) return;
                setLoadError(result.error ?? "");
                setCapabilities(result.capabilities ?? []);
            });
        return () => {
            live = false;
        };
    }, [role, t]);

    const sections = useMemo(
        () =>
            groupByArea(capabilities ?? [], (capability) => capability.area).map(
                ([area, entries]): Section<PresetPermissionItem> => ({
                    id: area,
                    label: areaLabel(t, area),
                    items: entries.map((capability) => ({
                        id: capability.permission,
                        label: permissionLabel(t, capability.permission),
                        inherited: capability.inherited
                    }))
                })
            ),
        [capabilities, t]
    );

    const search = useCallback((term: string) => findInviteThingsAction(term), []);
    const nameIssue = fieldIssue(core.personNameField, value.name.value);
    const usernameIssue = fieldIssue(core.usernameField, value.username.value);

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3">
                <div>
                    <p className={settingType.body}>{t("usersInvite.preset.profileTitle")}</p>
                    <p className={settingType.hint}>{t("usersInvite.preset.profileHint")}</p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <LockableField
                        id="invite-preset-name"
                        label={tc("invitePreset.fields.name")}
                        value={value.name.value}
                        locked={value.name.locked}
                        error={nameIssue ? validationMessage(tv, nameIssue) : null}
                        inputProps={{ autoComplete: "off", maxLength: 120 }}
                        onChange={(next) => onChange({ ...value, name: { value: next, locked: next.trim() ? value.name.locked : false } })}
                        onBlur={() => onChange({ ...value, name: { ...value.name, value: core.normalizePersonName(value.name.value) } })}
                        onLockedChange={(locked) => onChange({ ...value, name: { ...value.name, locked } })}
                    />
                    <LockableField
                        id="invite-preset-username"
                        label={tc("invitePreset.fields.username")}
                        value={value.username.value}
                        locked={value.username.locked}
                        error={usernameIssue ? validationMessage(tv, usernameIssue) : null}
                        inputProps={{ autoComplete: "off", maxLength: 30 }}
                        onChange={(next) =>
                            onChange({ ...value, username: { value: next, locked: next.trim() ? value.username.locked : false } })
                        }
                        onBlur={() =>
                            onChange({ ...value, username: { ...value.username, value: value.username.value.trim().toLowerCase() } })
                        }
                        onLockedChange={(locked) => onChange({ ...value, username: { ...value.username, locked } })}
                    />
                </div>
                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <p className={settingType.body}>{t("usersInvite.preset.emailOpen")}</p>
                        <p className={settingType.hint}>{t("usersInvite.preset.emailOpenHint")}</p>
                    </div>
                    <Switch
                        checked={!value.emailLocked}
                        aria-label={t("usersInvite.preset.emailOpen")}
                        onChange={(open) => onChange({ ...value, emailLocked: !open })}
                    />
                </div>
            </div>

            <div className="flex flex-col gap-2">
                <div>
                    <p className={settingType.body}>{t("usersInvite.preset.capabilitiesTitle")}</p>
                    <p className={settingType.hint}>{t("usersInvite.preset.capabilitiesHint")}</p>
                </div>
                {loadError ? (
                    <p role="alert" className={settingType.error}>
                        {loadError}
                    </p>
                ) : null}
                {capabilities === null ? (
                    <div className="flex flex-col gap-2" aria-busy="true">
                        {[0, 1, 2].map((row) => (
                            <Skeleton key={row} className="h-8 w-full" />
                        ))}
                    </div>
                ) : (
                    <PresetOverrideSections
                        sections={sections}
                        storageKey="admin.invite.capabilities"
                        value={value.permissions}
                        onChange={(permissions) => onChange({ ...value, permissions })}
                        words={{
                            onlyOverridden: t("usersDetail.capabilities.onlyOverridden"),
                            overriddenCount: (count) => t("usersDetail.capabilities.overriddenCount", { count }),
                            reset: t("usersDetail.capabilities.reset.button"),
                            roleAllows: t("usersDetail.capabilities.roleAllows"),
                            roleDoesNot: t("usersDetail.capabilities.roleDoesNot"),
                            inherit: t("usersDetail.capabilities.inherit"),
                            inheritTitle: t("usersDetail.capabilities.inheritTitle"),
                            allow: t("usersDetail.capabilities.allow"),
                            allowTitle: t("usersDetail.capabilities.allowTitle"),
                            deny: t("usersDetail.capabilities.deny"),
                            denyTitle: t("usersDetail.capabilities.denyTitle"),
                            label: (label) => t("usersDetail.capabilities.label", { label })
                        }}
                    />
                )}
            </div>

            <div className="flex flex-col gap-2">
                <div>
                    <p className={settingType.body}>{tc("invitePreset.grantsTitle")}</p>
                    <p className={settingType.hint}>{t("usersInvite.preset.grantsHint")}</p>
                </div>
                <PresetGrantsField value={value.grants} search={search} onChange={(grants) => onChange({ ...value, grants })} />
            </div>
        </div>
    );
}
