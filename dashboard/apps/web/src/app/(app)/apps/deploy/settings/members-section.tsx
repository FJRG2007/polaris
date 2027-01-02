"use client";

/**
 * Access: who can reach this project, to do what, where, and until when.
 *
 * The owner is rendered in and marked, but is not an entry and cannot be removed
 * - a list that does not show who owns the thing reads as if nobody does.
 *
 * Everything else is one entry per principal. A role covers the normal case in
 * one click; the things a role cannot say - "deploy it but never read the
 * variables", "development and not production", "until the end of the month" -
 * are the three controls beside it, and they are only shown when they are being
 * used, so the simple case stays one field and a button.
 */

import { RowSkeletons } from "@/components/row-skeletons";
import { SettingsCard } from "../project-settings";
import { Avatar, OrgAvatar } from "@/components/avatar";
import { useDisplayFormat } from "@/components/display-format";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";
import { searchPeopleAction } from "@/app/(app)/account/privacy/actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import type { ProjectAccessCandidates, ProjectMemberView } from "@/lib/deploy-project-service";
import { Building2, Clock, Crown, Globe2, Loader2, Pencil, UserPlus, Users } from "lucide-react";
import {
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogTitle,
    Select,
    cn,
    isDirty,
    settingType,
    useOptimisticRemove,
    removingRow
} from "@polaris/ui";
import {
    listProjectMembersAction,
    projectAccessCandidatesAction,
    projectSettingsAction,
    removeProjectMemberAction,
    setProjectAccessAction
} from "../project-actions";
import {
    expandProjectCapabilities,
    PROJECT_CAPABILITY_AREAS,
    PROJECT_CAPABILITY_META,
    PROJECT_CAPABILITIES,
    PROJECT_PRINCIPAL_LABELS,
    PROJECT_PRINCIPALS,
    PROJECT_ROLES,
    PROJECT_ROLE_CAPABILITIES,
    PROJECT_ROLE_HINTS,
    PROJECT_ROLE_LABELS,
    type ProjectCapability,
    type ProjectPrincipalKind,
    type ProjectRole
} from "@polaris/core";

/** The role picker, plus the answer for access a role cannot describe. A role
 *  reaching past what the reader holds themselves is not offered: an entry never
 *  grants more than the person writing it can do, so the server would refuse it. */
function roleOptions(
    grantable: readonly ProjectCapability[],
    t: NamespaceTranslator<"deploySettings">
): { value: string; label: string }[] {
    const held = new Set(grantable);
    return [
        ...PROJECT_ROLES.filter((role) =>
            expandProjectCapabilities(PROJECT_ROLE_CAPABILITIES[role]).every((capability) =>
                held.has(capability)
            )
        ).map((value) => ({ value, label: PROJECT_ROLE_LABELS[value] })),
        { value: "custom", label: t("members.custom") }
    ];
}

/** How many people are given access in one go. */
const MOST_AT_ONCE = 20;

const PRINCIPAL_OPTIONS = PROJECT_PRINCIPALS.map((value) => ({
    value,
    label: PROJECT_PRINCIPAL_LABELS[value]
}));

/** How long an entry lasts. Offered as durations rather than a date field: the
 *  question people are answering is "for how long", and a date picker makes them
 *  do the arithmetic themselves. */
const expiryOptions = (t: NamespaceTranslator<"deploySettings">) => [
    { value: "never", label: t("members.expiry.never") },
    { value: "7", label: t("members.expiry.days", { count: 7 }) },
    { value: "30", label: t("members.expiry.days", { count: 30 }) },
    { value: "90", label: t("members.expiry.days", { count: 90 }) },
    { value: "365", label: t("members.expiry.year") }
];

const PRINCIPAL_ICONS: Record<ProjectPrincipalKind, typeof Users> = {
    user: UserPlus,
    team: Users,
    org: Building2,
    everyone: Globe2
};

/**
 * Who an entry is for, drawn.
 *
 * A person is their face and an organization is its mark, the way they are
 * everywhere else here - a list of people that draws the same gray outline
 * against every name reads as a list of rows rather than of colleagues, and it
 * is the one screen where telling two of them apart at a glance matters.
 *
 * A team and the everyone entry keep the icon: neither has a picture, and
 * initials from "Everyone" would be a face for something that is not a person.
 */
function PrincipalFace({ entry }: { entry: ProjectMemberView }) {
    if (entry.principal === "user" && entry.principalId) {
        return <Avatar person={{ id: entry.principalId, name: entry.name }} size={28} />;
    }
    if (entry.principal === "org" && entry.principalId) {
        return <OrgAvatar org={{ id: entry.principalId, name: entry.name }} size={28} />;
    }
    const Icon = PRINCIPAL_ICONS[entry.principal];
    return (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
            <Icon className="size-4 shrink-0 text-muted-foreground" />
        </span>
    );
}

interface Environment {
    id: string;
    name: string;
}

/** What the editor holds while it is open. */
interface Draft {
    /** The entry being changed, or null when one is being written. */
    entryId: string | null;
    principal: ProjectPrincipalKind;
    principalId: string;
    /** The people a new entry is for; each gets one of their own. */
    people: readonly PickedPerson[];
    role: ProjectRole | "custom";
    capabilities: ProjectCapability[];
    environmentIds: string[];
    expiry: string;
}

function emptyDraft(grantable: readonly ProjectCapability[]): Draft {
    const held = new Set(grantable);
    const role = expandProjectCapabilities(PROJECT_ROLE_CAPABILITIES.developer).every(
        (capability) => held.has(capability)
    )
        ? "developer"
        : "viewer";
    return {
        entryId: null,
        principal: "user",
        principalId: "",
        people: [],
        role,
        capabilities: expandProjectCapabilities(PROJECT_ROLE_CAPABILITIES[role]),
        environmentIds: [],
        expiry: "never"
    };
}

function draftFrom(entry: ProjectMemberView): Draft {
    return {
        entryId: entry.id,
        principal: entry.principal,
        principalId: entry.principalId ?? "",
        people: [],
        role: entry.role,
        capabilities: entry.capabilities,
        environmentIds: entry.environmentIds ?? [],
        // An entry that already has a date keeps it until the editor is told
        // otherwise, so reopening one to change a capability does not silently
        // make it permanent.
        expiry: entry.expiresAt ? "keep" : "never"
    };
}

/** A draft as it would be saved: which capabilities and environments, in no order. */
function settledDraft(draft: Draft) {
    return {
        ...draft,
        capabilities: new Set(draft.capabilities),
        environmentIds: new Set(draft.environmentIds)
    };
}

/** The date an expiry choice lands on, or null for one that never lapses. */
function expiresAt(choice: string, existing: string | null): string | null {
    if (choice === "keep") return existing;
    if (choice === "never") return null;
    const days = Number(choice);
    return Number.isFinite(days) ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
}

export function MembersSection({ projectId }: { projectId: string }) {
    const t = useTranslations("deploySettings");
    const display = useDisplayFormat();
    const [members, setMembers] = useState<ProjectMemberView[] | null>(null);
    const [environments, setEnvironments] = useState<Environment[]>([]);
    const [candidates, setCandidates] = useState<ProjectAccessCandidates>({ orgs: [], teams: [] });
    const [canManage, setCanManage] = useState(false);
    /** What the reader may hand on, and where. The editor offers exactly this. */
    const [grantable, setGrantable] = useState<ProjectCapability[]>([]);
    const [grantableEnvironmentIds, setGrantableEnvironmentIds] = useState<string[] | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [removing, setRemoving] = useState<ProjectMemberView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [formError, setFormError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const removal = useOptimisticRemove(members ?? [], (member) => member.id);
    const tCommon = useTranslations("common");

    function load() {
        void listProjectMembersAction(projectId).then((result) => {
            if (result.error) {
                setError(result.error);
                setMembers([]);
                return;
            }
            setMembers(result.members ?? []);
            setCanManage(result.canManage ?? false);
            setGrantable(result.grantable ?? []);
            setGrantableEnvironmentIds(result.grantableEnvironmentIds ?? null);
            if (result.canManage) {
                void projectAccessCandidatesAction(projectId).then((answer) => {
                    if (answer.candidates) setCandidates(answer.candidates);
                });
            }
        });
        // The environments are what an entry can be limited to, so the editor
        // needs them before it can offer the choice.
        void projectSettingsAction(projectId).then((result) => {
            setEnvironments(result.settings?.environments ?? []);
        });
    }

    useEffect(load, [projectId]);

    const byId = useMemo(
        () => new Map(environments.map((entry) => [entry.id, entry.name])),
        [environments]
    );

    function save() {
        if (!draft) return;
        setFormError(null);
        const existing = members?.find((entry) => entry.id === draft.entryId)?.expiresAt ?? null;
        startTransition(async () => {
            const ids = draft.people.length > 0 ? draft.people.map((person) => person.id) : [draft.principalId];
            for (const [at, principalId] of ids.entries()) {
                const result = await setProjectAccessAction({
                    projectId,
                    principal: draft.principal,
                    principalId: principalId || undefined,
                    role: draft.role === "custom" ? undefined : draft.role,
                    capabilities: draft.role === "custom" ? draft.capabilities : undefined,
                    environmentIds: draft.environmentIds,
                    expiresAt: expiresAt(draft.expiry, existing)
                });
                if (result.error) {
                    setFormError(result.error);
                    // Whoever already has it is not asked for again.
                    setDraft({ ...draft, people: draft.people.slice(at) });
                    if (at > 0) load();
                    return;
                }
            }
            setDraft(null);
            load();
        });
    }

    function remove() {
        if (!removing) return;
        const memberId = removing.id;
        setRemoving(null);
        void removal.remove(memberId, () => removeProjectMemberAction({ projectId, memberId }), {
            keep: true,
            onRemoved: () => load(),
            onRefused: setError
        });
    }

    /** The second line of a row: who they are, then whatever narrows the entry. */
    function summarize(entry: ProjectMemberView): string {
        const parts: string[] = [];
        if (entry.contact) parts.push(entry.contact);
        if (entry.isOwner) return parts.join(" - ");
        parts.push(
            entry.role === "custom"
                ? t("members.permissions", { count: entry.capabilities.length })
                : PROJECT_ROLE_LABELS[entry.role]
        );
        if (entry.environmentIds) {
            const names = entry.environmentIds.map(
                (id) => byId.get(id) ?? t("members.removedEnvironment")
            );
            parts.push(names.length > 0 ? names.join(", ") : t("members.noEnvironment"));
        }
        if (entry.expiresAt) {
            parts.push(
                entry.expired
                    ? t("members.expiredLower")
                    : t("members.until", { date: display.date(entry.expiresAt) })
            );
        }
        return parts.join(" - ");
    }

    return (
        <div className="flex flex-col gap-4">
            <SettingsCard title={t("members.title")} description={t("members.description")}>
                {error && <p className={settingType.error}>{error}</p>}

                <div className="overflow-hidden rounded-md border border-border/60">
                    {members === null ? (
                        <RowSkeletons count={3} />
                    ) : (
                        members.map((entry) => {
                            return (
                                <div
                                    key={entry.id}
                                    inert={removal.isRemoving(entry.id) || undefined}
                                    className={cn(
                                        "flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0",
                                        removal.isRemoving(entry.id) && removingRow
                                    )}
                                >
                                    <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2.5">
                                        <PrincipalFace entry={entry} />
                                        <div className="min-w-0">
                                            <p
                                                className={cn(
                                                    settingType.body,
                                                    "flex items-center gap-2 truncate font-medium"
                                                )}
                                            >
                                                {entry.name}
                                                {entry.isOwner && (
                                                    <span className="inline-flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[0.625rem] text-muted-foreground">
                                                        <Crown className="size-3" />{" "}
                                                        {t("members.owner")}
                                                    </span>
                                                )}
                                                {entry.expired && (
                                                    <span className="inline-flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[0.625rem] text-warning">
                                                        <Clock className="size-3" />{" "}
                                                        {t("members.expired")}
                                                    </span>
                                                )}
                                            </p>
                                            <p className={cn(settingType.hint, "truncate")}>
                                                {summarize(entry)}
                                            </p>
                                        </div>
                                    </div>
                                    {canManage && !entry.isOwner && (
                                        <div className="ms-auto flex shrink-0 items-center gap-1">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={t("members.changeNamed", {
                                                    name: entry.name
                                                })}
                                                title={t("members.edit")}
                                                onClick={() => {
                                                    setFormError(null);
                                                    setDraft(draftFrom(entry));
                                                }}
                                            >
                                                <Pencil className="size-4" />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                disabled={removal.isRemoving(entry.id)}
                                                onClick={() => setRemoving(entry)}
                                            >
                                                {removal.isRemoving(entry.id)
                                                    ? tCommon("optimistic.removing")
                                                    : t("members.remove")}
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>

                {canManage && (
                    <div>
                        <Button
                            variant="outline"
                            onClick={() => {
                                setFormError(null);
                                setDraft(emptyDraft(grantable));
                            }}
                        >
                            <UserPlus className="size-4" />
                            {t("members.give")}
                        </Button>
                    </div>
                )}

                <dl className="flex flex-col gap-1">
                    {PROJECT_ROLES.map((entry) => (
                        <div key={entry} className={cn(settingType.small, "flex gap-2")}>
                            <dt className="w-20 shrink-0 font-medium">
                                {PROJECT_ROLE_LABELS[entry]}
                            </dt>
                            <dd className="text-muted-foreground">{PROJECT_ROLE_HINTS[entry]}</dd>
                        </div>
                    ))}
                </dl>
            </SettingsCard>

            {draft && (
                <AccessDialog
                    key={draft.entryId ?? "new"}
                    draft={draft}
                    environments={environments.filter(
                        (environment) =>
                            grantableEnvironmentIds === null ||
                            grantableEnvironmentIds.includes(environment.id)
                    )}
                    grantable={grantable}
                    everyEnvironment={grantableEnvironmentIds === null}
                    candidates={candidates}
                    onProject={members ?? []}
                    error={formError}
                    pending={pending}
                    onChange={setDraft}
                    onClose={() => setDraft(null)}
                    onSave={save}
                />
            )}

            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing?.name ?? ""}
                kind="entry"
                title={t("members.deleteTitle")}
                confirmLabel={t("members.removeAccess")}
                description={t("members.removeDescription")}
                pending={pending}
                onConfirm={remove}
            />
        </div>
    );
}

/** The editor. One dialog for writing an entry and for changing one: they are the
 *  same write, and a second entry for the same principal would be a second answer
 *  to a question that has one. */
function AccessDialog({
    draft,
    environments,
    grantable,
    everyEnvironment,
    candidates,
    onProject,
    error,
    pending,
    onChange,
    onClose,
    onSave
}: {
    draft: Draft;
    /** Only the ones the reader reaches themselves - an entry cannot be given an
     *  environment its author cannot open. */
    environments: Environment[];
    grantable: readonly ProjectCapability[];
    /** False when the reader is themselves limited to some environments, in which
     *  case an entry has to name the ones it covers. */
    everyEnvironment: boolean;
    candidates: ProjectAccessCandidates;
    /** Who has access already, the owner included. */
    onProject: readonly ProjectMemberView[];
    error: string | null;
    pending: boolean;
    onChange: (next: Draft) => void;
    onClose: () => void;
    onSave: () => void;
}) {
    const t = useTranslations("deploySettings");
    const patch = (values: Partial<Draft>): void => onChange({ ...draft, ...values });
    const search = useCallback(
        async (query: string) => {
            const { results = [] } = await searchPeopleAction(query);
            const here = new Set(
                onProject.flatMap((entry) => (entry.principal === "user" ? [entry.principalId] : []))
            );
            return {
                results: results.map((person) =>
                    here.has(person.id) ? { ...person, unavailable: t("members.hasAccess") } : person
                )
            };
        },
        [onProject, t]
    );

    /** Picking a role fills the checkboxes in, so switching to Custom starts from
     *  what was on screen rather than from nothing. */
    function pickRole(value: string): void {
        if (value === "custom") {
            patch({ role: "custom" });
            return;
        }
        const role = value as ProjectRole;
        patch({ role, capabilities: expandProjectCapabilities(PROJECT_ROLE_CAPABILITIES[role]) });
    }

    function toggleCapability(capability: ProjectCapability, on: boolean): void {
        const held = new Set(draft.capabilities);
        if (on) held.add(capability);
        else held.delete(capability);
        // Expanded on the way in, the way the server stores it - so a box that is
        // ticked because another one implies it is ticked on screen too.
        patch({ role: "custom", capabilities: expandProjectCapabilities(held) });
    }

    function toggleEnvironment(id: string, on: boolean): void {
        patch({
            environmentIds: on
                ? [...draft.environmentIds, id]
                : draft.environmentIds.filter((entry) => entry !== id)
        });
    }

    const teamOptions = candidates.teams.map((team) => ({
        value: team.id,
        label: `${team.orgName} / ${team.name}`
    }));
    const orgOptions = candidates.orgs.map((org) => ({ value: org.id, label: org.name }));
    const named =
        draft.principal === "everyone" ||
        Boolean(draft.principalId) ||
        (draft.principal === "user" && draft.people.length > 0);
    const ready = named && (everyEnvironment || draft.environmentIds.length > 0);
    // The entry as it was opened: a change put back gives nothing to save.
    const [loaded] = useState(() => draft);
    const unchanged = draft.entryId !== null && !isDirty(loaded, draft, settledDraft);

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[85vh] overflow-y-auto overscroll-contain">
                <DialogTitle>{draft.entryId ? t("members.change") : t("members.give")}</DialogTitle>
                <div className="flex flex-col gap-4 pt-2">
                    {!draft.entryId && (
                        <label className="flex flex-col gap-1.5">
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("members.for")}
                            </span>
                            <Select
                                value={draft.principal}
                                onValueChange={(value) =>
                                    patch({
                                        principal: value as ProjectPrincipalKind,
                                        principalId: "",
                                        people: []
                                    })
                                }
                                options={PRINCIPAL_OPTIONS}
                                aria-label={t("members.forLabel")}
                            />
                        </label>
                    )}

                    {draft.principal === "user" && !draft.entryId && (
                        <div className="flex flex-col gap-1.5">
                            <PeoplePicker
                                picked={draft.people}
                                onChange={(people) => patch({ people })}
                                max={MOST_AT_ONCE}
                                label={t("members.identifier")}
                                search={search}
                            />
                            <span className={settingType.hint}>{t("members.needsAccount")}</span>
                        </div>
                    )}

                    {draft.principal === "team" && !draft.entryId && (
                        <label className="flex flex-col gap-1.5">
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("members.team")}
                            </span>
                            {teamOptions.length > 0 ? (
                                <Select
                                    value={draft.principalId}
                                    onValueChange={(value) => patch({ principalId: value })}
                                    options={teamOptions}
                                    aria-label={t("members.team")}
                                />
                            ) : (
                                <span className={settingType.hint}>{t("members.noTeam")}</span>
                            )}
                        </label>
                    )}

                    {draft.principal === "org" && !draft.entryId && (
                        <label className="flex flex-col gap-1.5">
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("members.organization")}
                            </span>
                            {orgOptions.length > 0 ? (
                                <Select
                                    value={draft.principalId}
                                    onValueChange={(value) => patch({ principalId: value })}
                                    options={orgOptions}
                                    aria-label={t("members.organization")}
                                />
                            ) : (
                                <span className={settingType.hint}>
                                    {t("members.noOrganization")}
                                </span>
                            )}
                        </label>
                    )}

                    {draft.principal === "everyone" && !draft.entryId && (
                        <p className={settingType.hint}>{t("members.everyone")}</p>
                    )}

                    <label className="flex flex-col gap-1.5">
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("members.theyMay")}
                        </span>
                        <Select
                            value={draft.role}
                            onValueChange={pickRole}
                            options={roleOptions(grantable, t)}
                            aria-label={t("members.whatTheyMay")}
                        />
                    </label>

                    {draft.role === "custom" && (
                        <div className="flex flex-col gap-3 rounded-md border border-border/60 p-3">
                            {PROJECT_CAPABILITY_AREAS.filter((area) =>
                                grantable.some(
                                    (capability) =>
                                        PROJECT_CAPABILITY_META[capability].area === area
                                )
                            ).map((area) => (
                                <div key={area} className="flex flex-col gap-1.5">
                                    <p className={cn(settingType.small, "font-medium")}>{area}</p>
                                    {PROJECT_CAPABILITIES.filter(
                                        (capability) =>
                                            PROJECT_CAPABILITY_META[capability].area === area &&
                                            grantable.includes(capability)
                                    ).map((capability) => (
                                        <label
                                            key={capability}
                                            className={cn(
                                                settingType.small,
                                                "flex items-start gap-2"
                                            )}
                                        >
                                            <Checkbox
                                                checked={draft.capabilities.includes(capability)}
                                                onChange={(event) =>
                                                    toggleCapability(
                                                        capability,
                                                        event.target.checked
                                                    )
                                                }
                                            />
                                            <span>
                                                {PROJECT_CAPABILITY_META[capability].label}
                                                {PROJECT_CAPABILITY_META[capability].hint && (
                                                    <span className="block text-muted-foreground">
                                                        {PROJECT_CAPABILITY_META[capability].hint}
                                                    </span>
                                                )}
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("members.environments")}
                        </span>
                        {everyEnvironment && (
                            <label className={cn(settingType.small, "flex items-center gap-2")}>
                                <Checkbox
                                    checked={draft.environmentIds.length === 0}
                                    onChange={(event) =>
                                        patch({
                                            environmentIds: event.target.checked
                                                ? []
                                                : environments.slice(0, 1).map((entry) => entry.id)
                                        })
                                    }
                                />
                                {t("members.everyEnvironment")}
                            </label>
                        )}
                        {(!everyEnvironment || draft.environmentIds.length > 0) &&
                            environments.map((environment) => (
                                <label
                                    key={environment.id}
                                    className={cn(
                                        settingType.small,
                                        "flex items-center gap-2",
                                        everyEnvironment ? " ps-5" : ""
                                    )}
                                >
                                    <Checkbox
                                        checked={draft.environmentIds.includes(environment.id)}
                                        onChange={(event) =>
                                            toggleEnvironment(environment.id, event.target.checked)
                                        }
                                    />
                                    {environment.name}
                                </label>
                            ))}
                    </div>

                    <label className="flex flex-col gap-1.5">
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("members.expires")}
                        </span>
                        <Select
                            value={draft.expiry}
                            onValueChange={(value) => patch({ expiry: value })}
                            options={
                                draft.expiry === "keep"
                                    ? [
                                          { value: "keep", label: t("members.keepDate") },
                                          ...expiryOptions(t)
                                      ]
                                    : expiryOptions(t)
                            }
                            aria-label={t("members.whenEnds")}
                        />
                    </label>

                    {error && <p className={settingType.error}>{error}</p>}

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose}>
                            {t("members.cancel")}
                        </Button>
                        <Button onClick={onSave} disabled={pending || !ready || unchanged}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {draft.entryId ? t("members.save") : t("members.give")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
