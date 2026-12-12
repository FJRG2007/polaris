"use client";

/**
 * One member's page inside the organization: their role, the permissions they
 * hold on top of it, what of the organization's is shared with them and why,
 * their teams, suspending or removing them, and the history of all of it.
 *
 * Opened from their row, read when it opens rather than with the roster, so a
 * roster of thousands does not pay for every person's detail. Only whoever runs
 * the roster (`people.manage`) changes anything here, and the server checks that
 * again on every write; anybody else opening their own sees it read-only, with
 * the reason. Every change is drawn at once and put back, with the reason, if
 * the server refuses.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { ExternalLink, Search, X } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import type { Section } from "@/lib/permission-sections";
import { ActivityTable } from "@/components/activity-table";
import type { OrgMemberView } from "@/lib/orgs/org-service";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { revokeShareAction, shareManyAction } from "@/app/(app)/access-actions";
import { useOrgPermissionSections, type AppOrgPermissionView } from "../org-permission-catalog";
import { OverridePermissionSections, type OverrideItem } from "@/components/permission-sections";
import * as orgActions from "@/app/(app)/account/organizations/actions";
import {
    Badge,
    Button,
    Dialog,
    DialogDescription,
    DialogTitle,
    Input,
    Select,
    SheetContent,
    Skeleton,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

type OverrideState = "inherit" | "allow" | "deny";

export function MemberSheet({
    orgId,
    orgSlug,
    member,
    roles,
    canManage,
    currentUserId,
    listed,
    appPermissions,
    onClose
}: {
    orgId: string;
    orgSlug: string;
    /** The member to show; null while the sheet is closed. */
    member: OrgMemberView | null;
    roles: readonly { slug: string; name: string }[];
    canManage: boolean;
    currentUserId: string;
    /** The permissions this Polaris lists, as the role editor does. */
    listed: readonly string[];
    appPermissions: readonly AppOrgPermissionView[];
    onClose: () => void;
}) {
    const t = useTranslations("accountOrgs");
    return (
        <Dialog open={member !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
            <SheetContent className="sm:w-[44rem]" aria-describedby={undefined}>
                {member ? (
                    <MemberBody
                        key={member.userId}
                        orgId={orgId}
                        orgSlug={orgSlug}
                        member={member}
                        roles={roles}
                        canManage={canManage}
                        self={member.userId === currentUserId}
                        listed={listed}
                        appPermissions={appPermissions}
                        onClose={onClose}
                    />
                ) : (
                    <DialogTitle className="sr-only">{t("people.member.loading")}</DialogTitle>
                )}
            </SheetContent>
        </Dialog>
    );
}

function MemberBody({
    orgId,
    orgSlug,
    member,
    roles,
    canManage,
    self,
    listed,
    appPermissions,
    onClose
}: {
    orgId: string;
    orgSlug: string;
    member: OrgMemberView;
    roles: readonly { slug: string; name: string }[];
    canManage: boolean;
    self: boolean;
    listed: readonly string[];
    appPermissions: readonly AppOrgPermissionView[];
    onClose: () => void;
}) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const toast = useToast();
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const [detail, setDetail] = useState<orgActions.OrgMemberDetail | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<string | null>(null);

    const load = useCallback(() => {
        let live = true;
        void orgActions
            .orgMemberDetailAction(orgId, member.userId)
            .catch(() => ({ error: t("errors.memberFailed"), detail: undefined }))
            .then((result) => {
                if (!live) return;
                if (result.error || !result.detail)
                    setError(result.error ?? t("errors.memberFailed"));
                else {
                    setError("");
                    setDetail(result.detail);
                }
            });
        return () => {
            live = false;
        };
    }, [orgId, member.userId, t]);

    useEffect(load, [load]);

    const suspended = Boolean(detail?.suspendedAt ?? member.suspended);
    // Why a control is not offered, said once beside the controls it holds still.
    const lockedReason = !canManage ? t("people.member.manageOnly") : null;

    // ---- Role ------------------------------------------------------------
    const [role, setRole] = useState(member.role);
    const changeRole = async (next: string) => {
        if (next === role) return;
        const before = role;
        setRole(next);
        const result = await orgActions
            .setOrgMemberRoleAction(orgId, member.userId, next)
            .catch(() => ({
                error: t("errors.changeRole")
            }));
        if (result.error) {
            setRole(before);
            toast.show({ title: result.error });
            return;
        }
        router.refresh();
        load();
    };

    // ---- Permissions -----------------------------------------------------
    const catalog = useOrgPermissionSections(
        useMemo(() => new Set(listed.filter((permission) => permission !== "org.read")), [listed]),
        appPermissions
    );
    const sections = useMemo((): Section<OverrideItem>[] => {
        if (!detail) return [];
        const override = new Map(detail.overrides.map((one) => [one.permission, one.effect]));
        return catalog.map((section) => ({
            ...section,
            items: section.items.map((item) => ({
                ...item,
                inherited: core.hasOrgPermission(detail.rolePermissions, item.id),
                override: override.get(item.id) ?? null
            }))
        }));
    }, [catalog, detail]);

    const writeOverride = async (permission: string, state: OverrideState): Promise<boolean> => {
        const result = await orgActions
            .setOrgMemberOverrideAction(orgId, member.userId, { permission, effect: state })
            .catch(() => ({ error: t("errors.overrideFailed") }));
        if (result.error) {
            toast.show({ title: result.error });
            return false;
        }
        return true;
    };

    /** Draw the new overrides now; put the old ones back if the server refuses. */
    const applyOverrides = (changes: readonly { permission: string; state: OverrideState }[]) => {
        setDetail((current) => {
            if (!current) return current;
            let overrides = [...current.overrides];
            for (const { permission, state } of changes) {
                overrides = overrides.filter((one) => one.permission !== permission);
                if (state !== "inherit") overrides.push({ permission, effect: state });
            }
            return { ...current, overrides };
        });
    };

    const setOverride = async (permission: string, state: OverrideState) => {
        if (!detail) return;
        const before = detail.overrides;
        applyOverrides([{ permission, state }]);
        setBusy(permission);
        const ok = await writeOverride(permission, state);
        setBusy(null);
        if (!ok) setDetail((current) => (current ? { ...current, overrides: before } : current));
    };

    const resetSection = async (section: Section<OverrideItem>) => {
        if (!detail) return;
        const overridden = section.items.filter((item) => item.override !== null);
        const ok = await confirm({
            title: t("people.member.permissions.resetTitle", { area: section.label }),
            description: t("people.member.permissions.resetBody", { count: overridden.length }),
            confirmLabel: t("people.member.permissions.reset")
        });
        if (!ok) return;
        const before = detail.overrides;
        applyOverrides(
            overridden.map((item) => ({ permission: item.id, state: "inherit" as const }))
        );
        setBusy(section.id);
        for (const item of overridden) {
            if (!(await writeOverride(item.id, "inherit"))) {
                setDetail((current) => (current ? { ...current, overrides: before } : current));
                load();
                break;
            }
        }
        setBusy(null);
    };

    // ---- Teams -----------------------------------------------------------
    const removeFromTeam = async (team: { id: string; name: string }) => {
        if (!detail) return;
        const ok = await confirm({
            title: t("people.member.teams.removeTitle", { team: team.name }),
            description: t("people.member.teams.removeBody", { name: member.name }),
            confirmLabel: t("form.remove"),
            danger: true
        });
        if (!ok) return;
        const before = detail.teams;
        setDetail((current) =>
            current
                ? { ...current, teams: current.teams.filter((one) => one.id !== team.id) }
                : current
        );
        const result = await orgActions
            .removeTeamMemberAction(team.id, member.userId)
            .catch(() => ({
                error: t("errors.removeFromTeam")
            }));
        if (result.error) {
            setDetail((current) => (current ? { ...current, teams: before } : current));
            toast.show({ title: result.error });
            return;
        }
        toast.show({ title: t("people.member.teams.removed", { team: team.name }) });
        router.refresh();
    };

    // ---- Membership ------------------------------------------------------
    const setSuspended = async (next: boolean) => {
        if (next) {
            const ok = await confirm({
                title: t("people.member.danger.suspendTitle", { name: member.name }),
                description: t("people.member.danger.suspendBody"),
                confirmLabel: t("people.member.danger.suspend"),
                danger: true
            });
            if (!ok) return;
        }
        const before = detail;
        setDetail((current) =>
            current ? { ...current, suspendedAt: next ? new Date().toISOString() : null } : current
        );
        setBusy("suspend");
        const result = await orgActions
            .setOrgMemberSuspendedAction(orgId, member.userId, next)
            .catch(() => ({
                error: next ? t("errors.suspendFailed") : t("errors.restoreFailed")
            }));
        setBusy(null);
        if (result.error) {
            setDetail(before);
            toast.show({ title: result.error });
            return;
        }
        toast.show({
            title: next
                ? t("people.member.danger.suspended", { name: member.name })
                : t("people.member.danger.restored", { name: member.name })
        });
        router.refresh();
        load();
    };

    const remove = async () => {
        const ok = await confirm({
            title: t("people.removeTitle", { name: member.name }),
            description: t("people.removeBody"),
            confirmLabel: t("form.remove"),
            danger: true
        });
        if (!ok) return;
        setBusy("remove");
        const result = await orgActions.removeOrgMemberAction(orgId, member.userId).catch(() => ({
            error: t("errors.removePerson")
        }));
        setBusy(null);
        if (result.error) {
            toast.show({ title: result.error });
            return;
        }
        onClose();
        router.refresh();
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {confirmElement}
            <header className="flex min-w-0 items-center gap-3 border-b border-border px-4 py-3 pe-12">
                <Avatar person={{ id: member.userId, name: member.name }} size={40} />
                <div className="flex min-w-0 flex-1 flex-col">
                    <DialogTitle className="truncate text-base font-semibold" title={member.name}>
                        {member.name}
                    </DialogTitle>
                    <DialogDescription
                        className={cn(settingType.hint, "truncate")}
                        title={member.contact}
                    >
                        {member.contact ||
                            t("people.member.joined", {
                                date: member.joinedAt ? format.date(member.joinedAt) : ""
                            })}
                    </DialogDescription>
                </div>
                {suspended ? (
                    <Badge variant="warning">{t("people.member.suspendedBadge")}</Badge>
                ) : null}
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4">
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                {lockedReason ? (
                    <p className={cn(settingType.hint, "rounded-md bg-muted px-3 py-2")}>
                        {lockedReason}
                    </p>
                ) : null}
                {suspended && detail?.suspendedAt ? (
                    <p className={cn(settingType.body, "rounded-md bg-warning-soft px-3 py-2")}>
                        {t("people.member.suspendedNote", {
                            date: format.date(detail.suspendedAt)
                        })}
                    </p>
                ) : null}

                <section className="flex flex-col gap-2" aria-labelledby="member-role">
                    <h3 id="member-role" className="text-sm font-medium">
                        {t("people.member.role.title")}
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                        {canManage ? (
                            <Select
                                value={role}
                                options={roles.map((one) => ({ value: one.slug, label: one.name }))}
                                aria-label={t("form.roleFor", { name: member.name })}
                                className={cn(settingType.body, "h-8 w-48")}
                                onValueChange={(next) => void changeRole(next)}
                            />
                        ) : (
                            <Badge variant="neutral">{member.roleName}</Badge>
                        )}
                        <span className={cn(settingType.hint, "min-w-0 flex-[1_1_12rem]")}>
                            {suspended
                                ? t("people.member.role.suspendedHint")
                                : t("people.member.role.hint")}
                        </span>
                    </div>
                </section>

                <section className="flex flex-col gap-2" aria-labelledby="member-permissions">
                    <div>
                        <h3 id="member-permissions" className="text-sm font-medium">
                            {t("people.member.permissions.title")}
                        </h3>
                        <p className={settingType.hint}>{t("people.member.permissions.hint")}</p>
                        {canManage && self ? (
                            <p className={settingType.hint}>{t("errors.overrideSelf")}</p>
                        ) : null}
                    </div>
                    {detail === null ? (
                        <div className="flex flex-col gap-2" aria-busy="true">
                            {[0, 1, 2].map((row) => (
                                <Skeleton key={row} className="h-8 w-full" />
                            ))}
                        </div>
                    ) : (
                        <OverridePermissionSections
                            sections={sections}
                            storageKey="org.member.permissions"
                            busy={busy}
                            disabled={!canManage || self}
                            onSet={(permission, state) => void setOverride(permission, state)}
                            onReset={(section) => void resetSection(section)}
                            words={{
                                onlyOverridden: t("people.member.permissions.onlyOverridden"),
                                overriddenCount: (count) =>
                                    t("people.member.permissions.overriddenCount", { count }),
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
                    )}
                </section>

                <MemberAccess orgId={orgId} member={member} canManage={canManage} />

                <section className="flex flex-col gap-2" aria-labelledby="member-teams">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 id="member-teams" className="text-sm font-medium">
                            {t("people.member.teams.title")}
                        </h3>
                        <Link
                            href={`/account/organizations/${orgSlug}/teams`}
                            className={cn(settingType.hint, "underline-offset-2 hover:underline")}
                        >
                            {t("people.member.teams.manage")}
                        </Link>
                    </div>
                    {detail === null ? (
                        <Skeleton className="h-8 w-full" />
                    ) : suspended ? (
                        <p className={settingType.hint}>{t("people.member.teams.suspended")}</p>
                    ) : detail.teams.length === 0 ? (
                        <p className={settingType.hint}>{t("people.member.teams.empty")}</p>
                    ) : (
                        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                            {detail.teams.map((team) => (
                                <li
                                    key={team.id}
                                    className="flex min-w-0 items-center gap-2 px-3 py-2"
                                >
                                    <span
                                        className={cn(settingType.body, "min-w-0 flex-1 truncate")}
                                        title={team.name}
                                    >
                                        {team.name}
                                    </span>
                                    {team.role === "maintainer" ? (
                                        <Badge variant="neutral">
                                            {t("people.member.teams.maintainer")}
                                        </Badge>
                                    ) : null}
                                    {canManage ? (
                                        <button
                                            type="button"
                                            className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger"
                                            aria-label={t("people.member.teams.removeTitle", {
                                                team: team.name
                                            })}
                                            title={t("people.member.teams.removeTitle", {
                                                team: team.name
                                            })}
                                            onClick={() => void removeFromTeam(team)}
                                        >
                                            <X className="size-4 shrink-0" />
                                        </button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </section>

                {detail?.canReadHistory ? (
                    <MemberHistory orgId={orgId} orgSlug={orgSlug} userId={member.userId} />
                ) : null}

                {canManage ? (
                    <section
                        className="flex flex-col gap-2 border-t border-border pt-4"
                        aria-labelledby="member-membership"
                    >
                        <h3 id="member-membership" className="text-sm font-medium">
                            {t("people.member.danger.title")}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={self || busy !== null || detail === null}
                                title={self ? t("errors.suspendSelf") : undefined}
                                onClick={() => void setSuspended(!suspended)}
                            >
                                {suspended
                                    ? t("people.member.danger.restore")
                                    : t("people.member.danger.suspend")}
                            </Button>
                            <Button
                                variant="danger"
                                size="sm"
                                disabled={busy !== null}
                                onClick={() => void remove()}
                            >
                                {self ? t("form.leave") : t("form.remove")}
                            </Button>
                        </div>
                        {self ? (
                            <p className={settingType.hint}>{t("errors.suspendSelf")}</p>
                        ) : null}
                    </section>
                ) : null}
            </div>
        </div>
    );
}

/**
 * What of the organization's is shared with this member, and why: shared with
 * them by name, through a team or through their role. A share to them by name
 * can be taken back here, and one of the organization's things handed to them.
 */
function MemberAccess({
    orgId,
    member,
    canManage
}: {
    orgId: string;
    member: OrgMemberView;
    canManage: boolean;
}) {
    const t = useTranslations("accountOrgs");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const [rows, setRows] = useState<orgActions.MemberAccessRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [reload, setReload] = useState(0);

    useEffect(() => {
        let live = true;
        void orgActions
            .orgMemberAccessAction(orgId, member.userId)
            .catch(() => ({ error: t("errors.accessFailed"), rows: undefined }))
            .then((result) => {
                if (!live) return;
                if (result.error) setError(result.error);
                else {
                    setError(null);
                    setRows(result.rows ?? []);
                }
            });
        return () => {
            live = false;
        };
    }, [orgId, member.userId, t, reload]);

    async function revoke(row: orgActions.MemberAccessRow) {
        const what = row.name ?? row.kind;
        const ok = await confirm({
            title: t("people.outside.revokeTitle", { what }),
            description: t("people.outside.revokeBody", { name: member.name }),
            confirmLabel: t("people.outside.revoke"),
            danger: true
        });
        if (!ok) return;
        const before = rows;
        setRows((current) => (current ?? []).filter((one) => one.grantId !== row.grantId));
        const result = await revokeShareAction(row.subject, row.subjectId, row.grantId).catch(
            () => ({
                error: t("people.outside.revokeFailed")
            })
        );
        if (result.error) {
            setRows(before);
            toast.show({ title: result.error });
            return;
        }
        toast.show({ title: t("people.outside.revoked") });
    }

    const via = (row: orgActions.MemberAccessRow) =>
        row.via === "team"
            ? t("people.member.access.viaTeam", { name: row.viaName ?? "" })
            : row.via === "role"
              ? t("people.member.access.viaRole", { name: row.viaName ?? member.roleName })
              : t("people.member.access.viaPerson");

    return (
        <section className="flex flex-col gap-2" aria-labelledby="member-access">
            {confirmElement}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                    <h3 id="member-access" className="text-sm font-medium">
                        {t("people.member.access.title")}
                    </h3>
                    <p className={settingType.hint}>{t("people.member.access.hint")}</p>
                </div>
                {canManage && !adding ? (
                    <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                        {t("people.member.access.add")}
                    </Button>
                ) : null}
            </div>
            {adding ? (
                <ShareWithMember
                    orgId={orgId}
                    member={member}
                    onDone={(given) => {
                        setAdding(false);
                        if (given) setReload((count) => count + 1);
                    }}
                />
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : rows === null ? (
                <ul
                    className="flex flex-col gap-2"
                    aria-busy="true"
                    aria-label={t("people.member.access.loading")}
                >
                    {[0, 1].map((one) => (
                        <li key={one} className="h-8 animate-pulse rounded-md bg-muted" />
                    ))}
                </ul>
            ) : rows.length === 0 ? (
                <p className={settingType.hint}>{t("people.member.access.empty")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {rows.map((row) => {
                        const what = row.name ?? row.kind;
                        return (
                            <li
                                key={row.grantId}
                                className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2"
                            >
                                <span className="flex min-w-0 flex-[1_1_12rem] flex-col">
                                    <span
                                        className={cn(settingType.body, "truncate")}
                                        title={`${what} - ${row.kind}`}
                                    >
                                        {row.name ?? (row.kind || t("people.outside.unnamed"))}
                                    </span>
                                    <span
                                        className={cn(settingType.hint, "truncate")}
                                        title={via(row)}
                                    >
                                        {row.name ? `${row.kind} - ` : ""}
                                        {via(row)}
                                    </span>
                                </span>
                                <Badge variant="neutral">{row.capability}</Badge>
                                {row.href ? (
                                    <a
                                        href={row.href}
                                        className="rounded p-1 text-muted-foreground hover:text-foreground"
                                        aria-label={`${t("people.outside.open")}: ${what}`}
                                        title={t("people.outside.open")}
                                    >
                                        <ExternalLink className="size-4 shrink-0" />
                                    </a>
                                ) : null}
                                {canManage && row.via === "person" ? (
                                    <button
                                        type="button"
                                        className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger"
                                        aria-label={t("people.outside.revokeLabel", {
                                            name: member.name,
                                            what
                                        })}
                                        title={t("people.outside.revoke")}
                                        onClick={() => void revoke(row)}
                                    >
                                        <X className="size-4 shrink-0" />
                                    </button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}

/** Find one of the organization's things the reader may share and hand it to
 *  this member, through the same write its own share dialog makes. */
function ShareWithMember({
    orgId,
    member,
    onDone
}: {
    orgId: string;
    member: OrgMemberView;
    onDone: (given: boolean) => void;
}) {
    const t = useTranslations("accountOrgs");
    const toast = useToast();
    const [query, setQuery] = useState("");
    const [things, setThings] = useState<orgActions.OrgThingRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<orgActions.OrgThingRow | null>(null);
    const [capability, setCapability] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) {
            setThings(null);
            return;
        }
        let live = true;
        const timer = setTimeout(() => {
            void orgActions
                .findOrgThingsAction(orgId, term)
                .catch(() => ({ error: t("errors.thingsFailed"), things: undefined }))
                .then((result) => {
                    if (!live) return;
                    if (result.error) setError(result.error);
                    else {
                        setError(null);
                        setThings(result.things ?? []);
                    }
                });
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [orgId, query, t]);

    const pick = (thing: orgActions.OrgThingRow) => {
        setPicked(thing);
        setCapability(thing.capabilities[0]?.value ?? "");
    };

    const give = async () => {
        if (!picked || !capability) return;
        setSaving(true);
        const result = await shareManyAction(picked.subject, picked.subjectId, {
            targets: [{ principalType: "user", principalId: member.userId }],
            grant: { capability }
        }).catch(() => ({ error: t("people.member.access.giveFailed") }));
        setSaving(false);
        if (result.error) {
            toast.show({ title: result.error });
            return;
        }
        toast.show({
            title: t("people.member.access.given", { what: picked.name, name: member.name })
        });
        onDone(true);
    };

    return (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            {picked ? (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="flex min-w-0 flex-[1_1_12rem] flex-col">
                        <span className={cn(settingType.body, "truncate")} title={picked.name}>
                            {picked.name}
                        </span>
                        <span className={cn(settingType.hint, "truncate")}>{picked.kind}</span>
                    </span>
                    <Select
                        value={capability}
                        options={picked.capabilities.map((one) => ({
                            value: one.value,
                            label: one.label
                        }))}
                        aria-label={t("people.member.access.capabilityFor", { what: picked.name })}
                        className={cn(settingType.body, "h-8 w-40")}
                        onValueChange={setCapability}
                    />
                    <Button size="sm" disabled={saving || !capability} onClick={() => void give()}>
                        {t("people.member.access.give")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => setPicked(null)}
                    >
                        {t("people.member.access.back")}
                    </Button>
                </div>
            ) : (
                <>
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("people.member.access.searchLabel")}
                        </span>
                        <span className="relative flex items-center">
                            <Search
                                aria-hidden
                                className="pointer-events-none absolute start-2 size-4 text-muted-foreground"
                            />
                            <Input
                                autoFocus
                                value={query}
                                maxLength={100}
                                placeholder={t("people.member.access.searchPlaceholder")}
                                className="ps-8"
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </span>
                    </label>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : things === null ? (
                        <p className={settingType.hint}>{t("people.member.access.searchHint")}</p>
                    ) : things.length === 0 ? (
                        <p className={settingType.hint}>{t("people.member.access.noMatch")}</p>
                    ) : (
                        <ul className="flex max-h-60 flex-col overflow-y-auto">
                            {things.map((thing) => (
                                <li key={`${thing.subject}:${thing.subjectId}`}>
                                    <button
                                        type="button"
                                        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted"
                                        onClick={() => pick(thing)}
                                    >
                                        <span
                                            className={cn(
                                                settingType.body,
                                                "min-w-0 flex-1 truncate"
                                            )}
                                            title={thing.name}
                                        >
                                            {thing.name}
                                        </span>
                                        <span className={cn(settingType.hint, "shrink-0")}>
                                            {thing.kind}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div>
                        <Button size="sm" variant="ghost" onClick={() => onDone(false)}>
                            {t("form.cancel")}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
}

/** The organization's history that names this member, newest first, with the
 *  way to the whole of it on Activity. */
function MemberHistory({
    orgId,
    orgSlug,
    userId
}: {
    orgId: string;
    orgSlug: string;
    userId: string;
}) {
    const t = useTranslations("accountOrgs");
    const [rows, setRows] = useState<orgActions.OrgMemberHistoryRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void orgActions
            .orgMemberHistoryAction(orgId, userId)
            .catch(() => ({ error: t("errors.historyFailed"), rows: undefined }))
            .then((result) => {
                if (!live) return;
                if (result.error) setError(result.error);
                else setRows(result.rows ?? []);
            });
        return () => {
            live = false;
        };
    }, [orgId, userId, t]);

    return (
        <section className="flex flex-col gap-2" aria-labelledby="member-history">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="member-history" className="text-sm font-medium">
                    {t("people.member.history.title")}
                </h3>
                <Link
                    href={`/account/organizations/${orgSlug}/activity?q=${encodeURIComponent(userId)}`}
                    className={cn(settingType.hint, "underline-offset-2 hover:underline")}
                >
                    {t("people.member.history.all")}
                </Link>
            </div>
            <ActivityTable
                rows={
                    rows?.map((row) => ({
                        id: row.id,
                        at: row.at,
                        context: row.actorName,
                        action: row.action,
                        metadata: row.metadata
                    })) ?? null
                }
                loading={rows === null && error === null}
                error={error}
                contextLabel={t("activity.who")}
                emptyLabel={t("people.member.history.empty")}
            />
        </section>
    );
}
