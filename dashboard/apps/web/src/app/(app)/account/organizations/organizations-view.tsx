"use client";

/**
 * The organizations this account is part of, and the dialog that starts one.
 *
 * The handle is the part people get wrong, so it is filled in from the name as
 * they type and stops following once they touch it - typing "Acme Design" and
 * getting `acme-design` is right often enough that asking twice is the annoying
 * part, and somebody who wants a different handle has already told us by editing
 * it.
 */

import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";
import type { SearchField } from "@polaris/core/search-text";
import Link from "next/link";
import { useState } from "react";
import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { orgValidationMessage } from "./org-validation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { OrgAvatar } from "@/components/avatar";
import type { OrgSummary } from "@/lib/orgs/org-service";
import { useConfirm } from "@/components/confirm-dialog";
import { Building2, Check, Plus, Users, X } from "lucide-react";
import type { OrgInvitationView } from "@/lib/orgs/invitation-service";
import { createOrgAction, leaveOrgAction, respondToOrgInvitationAction } from "./actions";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";

/**
 * The organizations waiting on an answer.
 *
 * Above the list rather than in a bell, because it is the one thing on this
 * screen that is somebody else's move on your account - and because an
 * invitation nobody answers expires, which is a worse outcome than either
 * answer.
 *
 * Accepting takes you to the organization. Turning one down says nothing to
 * anybody: it simply stops being there.
 */
/** What an organization is found by: its name first, then its address and what it says it is. */
const ORG_FIELDS: readonly SearchField<OrgSummary>[] = [
    { text: (org) => org.name, weight: 3 },
    { text: (org) => org.slug, weight: 2 },
    { text: (org) => [org.description, org.roleName] }
];

function Invitations({ invitations }: { invitations: readonly OrgInvitationView[] }) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");

    if (invitations.length === 0) return null;

    const answer = async (invitation: OrgInvitationView, accept: boolean) => {
        setBusy(invitation.id);
        setError("");
        const result = await runAction(
            () => respondToOrgInvitationAction(invitation.id, accept),
            setError
        );
        setBusy("");
        if (!result || result.error) return;
        // A restricted role opens none of the organization's screens, so there
        // is nowhere to take them; the list is where they see it.
        if (accept && result.slug && !result.restricted) {
            router.push(`/account/organizations/${result.slug}`);
        } else router.refresh();
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <p className={cn(settingType.body, "font-medium")}>
                    {t("list.invitations.heading", { count: invitations.length })}
                </p>
                <ul className="flex flex-col gap-2">
                    {invitations.map((invitation) => (
                        <li
                            key={invitation.id}
                            className="border-border flex flex-wrap items-center gap-3 rounded-md border px-3 py-2"
                        >
                            <OrgAvatar
                                org={{ id: invitation.orgId, name: invitation.orgName }}
                                size={32}
                            />
                            <span className="min-w-0 flex-[1_1_16rem]">
                                <span
                                    className={cn(settingType.body, "block truncate")}
                                    title={invitation.orgName}
                                >
                                    {invitation.orgName}
                                </span>
                                <span className={cn(settingType.hint, "block truncate")}>
                                    {t("list.invitations.askedBy", {
                                        name: invitation.invitedBy,
                                        role: invitation.roleName.toLowerCase()
                                    })}
                                </span>
                            </span>
                            <Button
                                className="ms-auto"
                                size="xs"
                                disabled={busy === invitation.id}
                                onClick={() => void answer(invitation, true)}
                            >
                                <Check className="size-3.5 shrink-0" />{" "}
                                {t("list.invitations.accept")}
                            </Button>
                            <Button
                                size="xs"
                                variant="ghost"
                                disabled={busy === invitation.id}
                                aria-label={t("list.invitations.decline", {
                                    org: invitation.orgName
                                })}
                                onClick={() => void answer(invitation, false)}
                            >
                                <X className="size-3.5 shrink-0" />
                            </Button>
                        </li>
                    ))}
                </ul>
                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}
            </CardBody>
        </Card>
    );
}

/**
 * An organization this account is on under a restricted role.
 *
 * Not a link: every screen of it is gated on seeing the organization, which is
 * exactly what a restricted role withholds, so the row would open a page that
 * does not exist for them. What they can do from here is recognize it, see why
 * it opens nothing, and leave.
 */
function RestrictedOrgRow({ org }: { org: OrgSummary }) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [error, setError] = useState("");

    const leave = async () => {
        const ok = await confirm({
            title: t("list.restricted.leaveTitle", { org: org.name }),
            description: t("list.restricted.leaveBody"),
            confirmLabel: t("form.leave"),
            danger: true
        });
        if (!ok) return;
        setError("");
        const result = await runAction(() => leaveOrgAction(org.id), setError);
        if (result && !result.error) router.refresh();
    };

    return (
        <div className="border-border flex flex-wrap items-center gap-3 rounded-lg border px-3 py-3">
            <OrgAvatar org={org} size={36} />
            <span className="min-w-0 flex-[1_1_16rem]">
                <span className="flex items-center gap-2">
                    <span className={cn(settingType.body, "truncate font-medium")} title={org.name}>
                        {org.name}
                    </span>
                    <Badge variant="neutral">{org.roleName}</Badge>
                </span>
                <span className={cn(settingType.hint, "block truncate")}>
                    {t("list.restricted.hint")}
                </span>
            </span>
            <Button className="ms-auto" size="xs" variant="ghost" onClick={() => void leave()}>
                {t("form.leave")}
            </Button>
            {error ? (
                <p role="alert" className={cn(settingType.error, "w-full")}>
                    {error}
                </p>
            ) : null}
            {confirmElement}
        </div>
    );
}

export function OrganizationsView({
    orgs,
    invitations,
    canCreate,
    blockedReason,
    memberLimit
}: {
    orgs: OrgSummary[];
    /** Organizations waiting on this account's answer. Above the list, because
     *  they are the only thing on this screen anybody is waiting for. */
    invitations: OrgInvitationView[];
    canCreate: boolean;
    /** Why the button is not there, in the words the policy uses. */
    blockedReason: string | null;
    /** Roster cap this instance sets, or 0 for none. Shown up front so nobody
     *  builds a plan around a size they cannot reach. */
    memberLimit: number;
}) {
    const t = useTranslations("accountOrgs");
    const tv = useTranslations("validation");
    const router = useRouter();
    const orgsFilter = useListFilter(orgs, ORG_FIELDS);
    const [creating, setCreating] = useState(false);
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [slugTouched, setSlugTouched] = useState(false);
    const [description, setDescription] = useState("");
    const [error, setError] = useState("");
    useResetOnOpen(creating, () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setError("");
    });
    const [saving, setSaving] = useState(false);

    const parsed = core.organizationSchema.safeParse({ name, slug, description });
    const issue =
        name || slug
            ? parsed.success
                ? null
                : orgValidationMessage(t, tv, parsed.error.issues[0]?.message)
            : null;

    const reset = () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setError("");
    };

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!parsed.success) return;
        setSaving(true);
        setError("");
        const result = await runAction(() => createOrgAction(parsed.data), setError);
        setSaving(false);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        setCreating(false);
        reset();
        router.push(`/account/organizations/${result.slug}`);
    };

    return (
        <div className="flex flex-col gap-3">
            <Invitations invitations={invitations} />

            <div className="flex items-center justify-between gap-3">
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {orgs.length === 0 ? t("list.none") : t("list.count", { count: orgs.length })}
                </p>
                {canCreate ? (
                    <Button size="sm" onClick={() => setCreating(true)}>
                        <Plus className="size-4" /> {t("list.new")}
                    </Button>
                ) : (
                    <span className={settingType.hint}>{blockedReason}</span>
                )}
            </div>

            {orgsFilter.offered && (
                <ListFilter value={orgsFilter.query} onChange={orgsFilter.setQuery} />
            )}
            {orgs.length === 0 ? (
                <Card>
                    <CardBody className="flex flex-col items-center gap-2 py-10 text-center">
                        <Building2 className="text-muted-foreground size-6" />
                        <p className={settingType.body}>{t("list.emptyTitle")}</p>
                        <p className={cn(settingType.hint, "max-w-sm")}>{t("list.emptyBody")}</p>
                    </CardBody>
                </Card>
            ) : orgsFilter.shown.length === 0 ? (
                <ListFilterEmpty query={orgsFilter.term} className={settingType.hint} />
            ) : (
                <ul className="flex flex-col gap-2">
                    {orgsFilter.shown.map((org) => (
                        <li key={org.id}>
                            {org.restricted ? (
                                <RestrictedOrgRow org={org} />
                            ) : (
                                <Link
                                    // A successor is not on the roster, so the
                                    // overview is not theirs to open; their row goes
                                    // straight to the one screen that is.
                                    href={`/account/organizations/${org.slug}${org.role === "successor" ? "/admin/settings" : ""}`}
                                    className="border-border hover:bg-muted flex items-center gap-3 rounded-lg border px-3 py-3 transition-colors"
                                >
                                    <OrgAvatar org={org} size={36} />
                                    <span className="min-w-0 flex-1">
                                        <span className="flex items-center gap-2">
                                            <span
                                                className={cn(
                                                    settingType.body,
                                                    "truncate font-medium"
                                                )}
                                                title={org.name}
                                            >
                                                {org.name}
                                            </span>
                                            <Badge
                                                variant={
                                                    org.role === "owner" ? "primary" : "neutral"
                                                }
                                            >
                                                {org.roleName}
                                            </Badge>
                                        </span>
                                        <span className={cn(settingType.hint, "block truncate")}>
                                            @{org.slug}
                                            {org.description ? ` - ${org.description}` : ""}
                                        </span>
                                    </span>
                                    <span
                                        className={cn(
                                            settingType.hint,
                                            "hidden shrink-0 items-center gap-3 sm:flex"
                                        )}
                                    >
                                        <span className="flex items-center gap-1">
                                            <Users className="size-3.5 shrink-0" />{" "}
                                            {org.memberCount}
                                        </span>
                                        <span>{t("list.teams", { count: org.teamCount })}</span>
                                        <span>{t("list.spaces", { count: org.spaceCount })}</span>
                                    </span>
                                </Link>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            <Dialog
                open={creating}
                onOpenChange={(open) => {
                    setCreating(open);
                    if (!open) reset();
                }}
            >
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("list.create.title")}</DialogTitle>
                        <DialogDescription>
                            {memberLimit > 0
                                ? t("list.create.bodyWithLimit", { limit: memberLimit })
                                : t("list.create.body")}
                        </DialogDescription>
                    </DialogHeader>
                    <form className="flex flex-col gap-3" onSubmit={submit}>
                        <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                            {t("form.name")}
                            <Input
                                value={name}
                                autoFocus
                                placeholder={t("list.create.namePlaceholder")}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    if (!slugTouched) setSlug(core.suggestSlug(event.target.value));
                                }}
                            />
                        </label>
                        <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                            {t("form.handle")}
                            <Input
                                value={slug}
                                placeholder={t("list.create.handlePlaceholder")}
                                onChange={(event) => {
                                    setSlugTouched(true);
                                    setSlug(event.target.value);
                                }}
                            />
                            <span className={settingType.hint}>{t("list.create.handleHint")}</span>
                        </label>
                        <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                            {t("form.description")}
                            <Textarea
                                value={description}
                                rows={2}
                                placeholder={t("list.create.descriptionPlaceholder")}
                                onChange={(event) => setDescription(event.target.value)}
                            />
                        </label>
                        {(issue || error) && (
                            <p
                                role="alert"
                                className={cn(
                                    settingType.body,
                                    "bg-danger-soft text-danger-ink rounded-md px-3 py-2"
                                )}
                            >
                                {error || issue}
                            </p>
                        )}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => setCreating(false)}
                            >
                                {t("form.cancel")}
                            </Button>
                            <Button type="submit" disabled={!parsed.success || saving}>
                                {t("form.create")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
