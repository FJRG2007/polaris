"use client";

/**
 * The pieces an invitation's preset is edited and shown with, shared by the
 * instance invite dialog and an organization's invite dialog so both read and
 * behave the same: a prefilled field with its lock, the permissions on top of
 * the role (the same three-way editor a person's own permissions use), the
 * things handed over on arrival (the same picker a member's sheet uses), and
 * the one-line summary the invites lists draw.
 */

import { useMemo, useState } from "react";
import * as core from "@polaris/core";
import { Lock, LockOpen, Plus, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Section, SectionItem } from "@/lib/permission-sections";
import { Badge, Button, Input, cn, settingType, type InputProps } from "@polaris/ui";
import { ThingGrantPicker, type PickableThing, type ThingGrantPickerWords } from "@/components/thing-grant-picker";
import { OverridePermissionSections, type OverrideItem, type OverrideWords } from "@/components/permission-sections";

/** A prefilled value with the switch that says whether the invitee may change it. */
export function LockableField({
    id,
    label,
    value,
    locked,
    error,
    onChange,
    onLockedChange,
    onBlur,
    inputProps
}: {
    id: string;
    label: string;
    value: string;
    locked: boolean;
    error?: string | null;
    onChange: (value: string) => void;
    onLockedChange: (locked: boolean) => void;
    onBlur?: () => void;
    inputProps?: Omit<InputProps, "value" | "onChange" | "onBlur" | "id">;
}) {
    const t = useTranslations("common");
    const lockLabel = locked ? t("invitePreset.unlock", { field: label }) : t("invitePreset.lock", { field: label });
    return (
        <div className="flex flex-col gap-1">
            <label htmlFor={id} className={settingType.body}>
                {label}
            </label>
            <div className="flex min-w-0 items-center gap-2">
                <Input
                    id={id}
                    className="min-w-0 flex-1"
                    value={value}
                    aria-invalid={Boolean(error)}
                    onChange={(event) => onChange(event.target.value)}
                    onBlur={onBlur}
                    {...inputProps}
                />
                <Button
                    type="button"
                    size="sm"
                    variant={locked ? "secondary" : "ghost"}
                    aria-pressed={locked}
                    aria-label={lockLabel}
                    title={lockLabel}
                    disabled={value.trim() === ""}
                    onClick={() => onLockedChange(!locked)}
                >
                    {locked ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
                </Button>
            </div>
            {error ? <p className={settingType.error}>{error}</p> : null}
        </div>
    );
}

type Override = { permission: string; effect: core.OrgOverrideEffect };

/** One permission as the preset editor lists it: what the chosen role says. */
export interface PresetPermissionItem extends SectionItem {
    readonly inherited: boolean;
}

/**
 * The permissions an invitation switches on or off on top of the role it
 * offers. Nothing is written until the invitation is saved, so an area is
 * handed back to the role at once rather than one write at a time.
 */
export function PresetOverrideSections({
    sections,
    value,
    onChange,
    words,
    storageKey,
    disabled = false
}: {
    sections: readonly Section<PresetPermissionItem>[];
    value: readonly Override[];
    onChange: (next: Override[]) => void;
    words: OverrideWords;
    storageKey: string;
    disabled?: boolean;
}) {
    const drawn = useMemo((): Section<OverrideItem>[] => {
        const set = new Map(value.map((one) => [one.permission, one.effect]));
        return sections.map((section) => ({
            ...section,
            items: section.items.map((item) => ({ ...item, override: set.get(item.id) ?? null }))
        }));
    }, [sections, value]);
    return (
        <OverridePermissionSections
            sections={drawn}
            storageKey={storageKey}
            busy={null}
            disabled={disabled}
            words={words}
            onSet={(permission, state) =>
                onChange([
                    ...value.filter((one) => one.permission !== permission),
                    ...(state === "inherit" ? [] : [{ permission, effect: state }])
                ])
            }
            onReset={(section) => {
                const inSection = new Set(section.items.map((item) => item.id));
                onChange(value.filter((one) => !inSection.has(one.permission)));
            }}
        />
    );
}

/** The things an invitation hands over on arrival, and the picker that adds one. */
export function PresetGrantsField({
    value,
    onChange,
    search,
    pickerWords,
    disabled = false
}: {
    value: readonly core.PresetGrant[];
    onChange: (next: core.PresetGrant[]) => void;
    search: (term: string) => Promise<{ things?: readonly PickableThing[]; error?: string }>;
    pickerWords?: ThingGrantPickerWords;
    disabled?: boolean;
}) {
    const t = useTranslations("common");
    const [adding, setAdding] = useState(false);
    const [labels, setLabels] = useState<Record<string, string>>({});
    const chosen = useMemo(() => new Set(value.map((one) => `${one.subject}:${one.subjectId}`)), [value]);
    const full = value.length >= core.MAX_PRESET_GRANTS;

    const add = (thing: PickableThing, capability: string) => {
        const key = `${thing.subject}:${thing.subjectId}`;
        setLabels((current) => ({
            ...current,
            [key]: thing.capabilities.find((one) => one.value === capability)?.label ?? capability
        }));
        onChange([...value, { subject: thing.subject, subjectId: thing.subjectId, capability, name: thing.name }]);
        setAdding(false);
        return true;
    };

    return (
        <div className="flex flex-col gap-2">
            {value.length === 0 ? (
                <p className={settingType.hint}>{t("invitePreset.grantsEmpty")}</p>
            ) : (
                <ul className="flex flex-col gap-1">
                    {value.map((grant) => {
                        const key = `${grant.subject}:${grant.subjectId}`;
                        const name = grant.name || t("invitePreset.unnamed");
                        return (
                            <li key={key} className="flex min-w-0 items-center gap-2 rounded-md bg-muted/50 px-2 py-1">
                                <span className={cn(settingType.body, "min-w-0 flex-1 truncate")} title={name}>
                                    {name}
                                </span>
                                <Badge variant="neutral" className="shrink-0">
                                    {labels[key] ?? grant.capability}
                                </Badge>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={disabled}
                                    aria-label={t("invitePreset.remove", { what: name })}
                                    title={t("invitePreset.remove", { what: name })}
                                    onClick={() => onChange(value.filter((one) => one !== grant))}
                                >
                                    <X className="size-4" />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {adding ? (
                <ThingGrantPicker
                    search={search}
                    exclude={chosen}
                    words={pickerWords}
                    onCancel={() => setAdding(false)}
                    onGive={add}
                />
            ) : (
                <div>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled || full}
                        title={full ? t("invitePreset.grantsFull") : undefined}
                        onClick={() => setAdding(true)}
                    >
                        <Plus className="size-4 shrink-0" /> {t("invitePreset.addThing")}
                    </Button>
                </div>
            )}
        </div>
    );
}

/** What an invitation sets up, in one wrapping line of badges for a list row.
 *  Nothing at all when it sets up nothing beyond the role. */
export function PresetSummary({ preset }: { preset: core.InvitePreset | null }) {
    const t = useTranslations("common");
    if (!preset) return null;
    const profile = preset.profile;
    const prefilled = [
        profile.name ? { label: t("invitePreset.fields.name"), locked: profile.name.locked } : null,
        profile.username ? { label: t("invitePreset.fields.username"), locked: profile.username.locked } : null,
        profile.email?.locked === false ? { label: t("invitePreset.fields.emailOpen"), locked: false } : null
    ].filter((one): one is { label: string; locked: boolean } => one !== null);
    const permissions = preset.permissions.length + preset.orgPermissions.length;
    if (prefilled.length === 0 && permissions === 0 && preset.grants.length === 0) return null;
    const things = preset.grants.map((grant) => grant.name || t("invitePreset.unnamed")).join(", ");
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-1">
            {prefilled.map((one) => (
                <Badge key={one.label} variant="neutral" className="gap-1">
                    {one.locked ? <Lock aria-hidden className="size-3" /> : null}
                    {one.locked ? t("invitePreset.lockedField", { field: one.label }) : one.label}
                </Badge>
            ))}
            {permissions > 0 ? <Badge variant="neutral">{t("invitePreset.permissions", { count: permissions })}</Badge> : null}
            {preset.grants.length > 0 ? (
                <Badge variant="neutral" title={things}>
                    {t("invitePreset.things", { count: preset.grants.length })}
                </Badge>
            ) : null}
        </span>
    );
}

/** A preset as a form holds it while it is being edited: every field present,
 *  blank meaning "not prefilled". */
export interface PresetDraft {
    readonly name: { value: string; locked: boolean };
    readonly username: { value: string; locked: boolean };
    /** Whether the invitee must keep the address the invitation went to. */
    readonly emailLocked: boolean;
    readonly permissions: readonly Override[];
    readonly orgPermissions: readonly Override[];
    readonly grants: readonly core.PresetGrant[];
}

export const EMPTY_PRESET_DRAFT: PresetDraft = {
    name: { value: "", locked: false },
    username: { value: "", locked: false },
    emailLocked: true,
    permissions: [],
    orgPermissions: [],
    grants: []
};

/** The draft a stored preset is edited from. */
export function presetDraft(preset: core.InvitePreset | null | undefined): PresetDraft {
    if (!preset) return EMPTY_PRESET_DRAFT;
    return {
        name: { value: preset.profile.name?.value ?? "", locked: preset.profile.name?.locked ?? false },
        username: { value: preset.profile.username?.value ?? "", locked: preset.profile.username?.locked ?? false },
        emailLocked: core.emailLocked(preset),
        permissions: preset.permissions,
        orgPermissions: preset.orgPermissions,
        grants: preset.grants
    };
}

/** What a draft sends: blank fields left out, and the server's schema - the
 *  same one the form validates against - decides the rest. */
export function draftPreset(draft: PresetDraft) {
    const name = draft.name.value.trim();
    const username = draft.username.value.trim();
    return {
        profile: {
            ...(name ? { name: { value: name, locked: draft.name.locked } } : {}),
            ...(username ? { username: { value: username, locked: draft.username.locked } } : {}),
            ...(draft.emailLocked ? {} : { email: { locked: false } })
        },
        permissions: [...draft.permissions],
        orgPermissions: [...draft.orgPermissions],
        grants: [...draft.grants]
    };
}
