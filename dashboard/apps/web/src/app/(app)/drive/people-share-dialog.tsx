"use client";

/**
 * Giving a file or folder to somebody on this instance: a person, a group, a
 * whole organization, or an address that has no account yet.
 *
 * The other share dialog mints a link for whoever holds it; this one names
 * recipients, which is the one somebody reaches for first and the only one that
 * works when what is being shared should stay inside the instance. They are kept
 * apart rather than tabbed together because the questions have nothing in common
 * - a link asks about passwords, download caps and which countries may open it,
 * a recipient asks who and whether they may change it.
 *
 * What the owning organization's sharing level forbids is switched off here with
 * the reason beside it, never offered and then refused - and the server asks the
 * same question again, because this screen is not what decides.
 *
 * Who already holds the item is listed underneath, because "who can see this"
 * is the question people actually open a share dialog to answer, and a dialog
 * that only ever adds leaves them guessing.
 */

import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { useAppUrl } from "@/components/app-url";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ItemShare, OfferedGroup, PendingInvite, ShareContext } from "./sharing-types";
import {
    DEFAULT_EXTERNAL_SHARING_LEVEL,
    DRIVE_GRANT_NOTE_MAX,
    DRIVE_SHARE_PRESETS,
    inviteByEmailInputSchema,
    sharingLevelAllows,
    type FoundOrg
} from "@polaris/core";
import { Building2, Loader2, Mail, ShieldAlert, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ExpirySelect } from "@/components/expiry-select";
import { useDisplayFormat } from "@/components/display-format";
import type { DriveShareRole } from "@/lib/drive-sharing";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";
import { OrgPicker } from "./org-picker";
import {
    findSharePeopleAction,
    inviteByEmailAction,
    revokeInviteAction,
    shareItemAction,
    stopSharingAction
} from "./sharing-actions";
import {
    Badge,
    Button,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select,
    cn,
    removingRow
} from "@polaris/ui";
import * as polls from "./drive-reads";

export interface PeopleShareTarget {
    connectionId: string;
    path: string;
    name: string;
    isDir: boolean;
}

type Kind = "people" | "org" | "email";

const PRESET_LABELS = {
    view: "peopleShare.presets.view",
    add: "peopleShare.presets.add",
    together: "peopleShare.presets.together"
} as const satisfies Record<(typeof DRIVE_SHARE_PRESETS)[number]["id"], NamespaceKey<"drive">>;

const PRESET_HINTS = {
    view: "peopleShare.presetHints.view",
    add: "peopleShare.presetHints.add",
    together: "peopleShare.presetHints.together"
} as const satisfies Record<(typeof DRIVE_SHARE_PRESETS)[number]["id"], NamespaceKey<"drive">>;

/** What a grant made outside this dialog reads as, so nothing is rounded up. */
const ROLE_LABELS = {
    viewer: "roles.viewer",
    contributor: "roles.contributor",
    editor: "roles.editor",
    custom: "roles.custom"
} as const satisfies Record<DriveShareRole | "custom", NamespaceKey<"drive">>;

const OPEN: ShareContext = { orgId: null, orgName: null, level: DEFAULT_EXTERNAL_SHARING_LEVEL };

export function PeopleShareDialog({
    target,
    onOpenChange,
    onChanged
}: {
    target: PeopleShareTarget | null;
    onOpenChange: (open: boolean) => void;
    /** Something changed, so whatever drew the item should look again. */
    onChanged?: () => void;
}) {
    const [leavingInvite, setLeavingInvite] = useState<string | null>(null);
    const t = useTranslations("drive");
    const appUrl = useAppUrl();
    const format = useDisplayFormat();
    const [kind, setKind] = useState<Kind>("people");
    const [picked, setPicked] = useState<readonly PickedPerson[]>([]);
    const [pickedOrg, setPickedOrg] = useState<FoundOrg | null>(null);
    const [email, setEmail] = useState("");
    const [inviteUrl, setInviteUrl] = useState<string | null>(null);
    const [groups, setGroups] = useState<OfferedGroup[]>([]);
    // Who the searches so far said is outside the organization, so a chip picked
    // three searches ago still counts towards the notice.
    const [outsiders, setOutsiders] = useState<ReadonlySet<string>>(new Set());
    const [groupId, setGroupId] = useState("");
    const [role, setRole] = useState<DriveShareRole>("viewer");
    const [note, setNote] = useState("");
    const [expiresAt, setExpiresAt] = useState("");
    const [holders, setHolders] = useState<ItemShare[] | null>(null);
    const [invites, setInvites] = useState<PendingInvite[]>([]);
    const [context, setContext] = useState<ShareContext>(OPEN);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const connectionId = target?.connectionId;
    const path = target?.path;

    // An answer about an item the dialog has moved on from is not this one's.
    const asked = useRef(0);
    const reload = useCallback(async () => {
        const mine = ++asked.current;
        if (connectionId === undefined || path === undefined) return;
        const result = await polls.itemShares(connectionId, path).catch(() => null);
        if (mine !== asked.current) return;
        if (!result) {
            setError(t("trash.somethingWentWrong"));
            return;
        }
        setHolders(result.people);
        setInvites(result.invites);
        setContext(result.context);
        if (result.error) setError(result.error);
    }, [connectionId, path, t]);

    /** Runs a change with the controls off, and always gives them back. */
    async function whileBusy(change: () => Promise<void>) {
        setBusy(true);
        try {
            await change();
        } catch {
            setError(t("trash.somethingWentWrong"));
        } finally {
            setBusy(false);
        }
    }

    const searchPeople = useCallback(
        async (query: string) => {
            const found = await findSharePeopleAction(query, connectionId);
            const outside = (found.results ?? []).filter((person) => person.outside);
            if (outside.length > 0) {
                setOutsiders((prev) => new Set([...prev, ...outside.map((person) => person.id)]));
            }
            return found;
        },
        [connectionId]
    );

    useEffect(() => {
        if (connectionId === undefined) {
            asked.current += 1;
            setHolders(null);
            return;
        }
        // A dialog opens empty: nothing from the last item it was opened for.
        setKind("people");
        setPicked([]);
        setPickedOrg(null);
        setOutsiders(new Set());
        setEmail("");
        setInviteUrl(null);
        setGroupId("");
        setRole("viewer");
        setNote("");
        setExpiresAt("");
        setInvites([]);
        setContext(OPEN);
        setError(null);
        void reload();
        // Somebody in no groups gets no group field at all rather than an empty
        // dropdown that looks like something failed to load.
        void polls.myShareGroups(connectionId).then(setGroups);
    }, [connectionId, path, reload]);

    if (!target) return null;

    // What the owning organization's level allows, so a switch it forbids is
    // shown off with the reason instead of failing after the press.
    const governed = context.orgId !== null;
    const orgAllowed = !governed || sharingLevelAllows(context.level, "account");
    const emailAllowed = !governed || sharingLevelAllows(context.level, "invite");
    const reason = t("peopleShare.kindOff", { org: context.orgName ?? "" });
    const held = (type: ItemShare["type"]) =>
        (holders ?? []).filter((holder) => holder.type === type).map((holder) => holder.id);
    const alreadyHeld = held("user");
    // A group that already holds the item is left out for the same reason a
    // person is: sharing to it again is not a second grant but a silent rewrite
    // of the one it has, down to clearing a date this dialog did not ask about.
    // Changing what a holder may do is done on their row underneath.
    const heldGroups = new Set(held("group"));
    const groupOptions = groups.filter((group) => !heldGroups.has(group.id));
    const ready =
        kind === "people"
            ? picked.length > 0 || groupId !== ""
            : kind === "org"
              ? pickedOrg !== null
              : inviteByEmailInputSchema.shape.email.safeParse(email).success;

    // Said once somebody outside the organization is chosen, before the press.
    const outsideNotice =
        governed &&
        ready &&
        (kind === "people"
            ? picked.some((person) => outsiders.has(person.id)) ||
              groups.some((group) => group.id === groupId && group.outside === true)
            : kind === "email" || pickedOrg?.id !== context.orgId);

    async function share() {
        if (!target || !ready) return;
        setError(null);
        setInviteUrl(null);
        const common = {
            connectionId: target.connectionId,
            path: target.path,
            role,
            note: note.trim() || undefined,
            expiresAt: expiresAt || undefined
        };

        let failed: string | null = null;
        if (kind === "email") {
            const result = await inviteByEmailAction({ ...common, email: email.trim() });
            if (result.error) failed = result.error;
            else {
                setInviteUrl(result.url ?? null);
                setEmail("");
            }
        } else {
            const recipients: Array<{
                principalType: "user" | "group" | "org";
                principalId: string;
            }> =
                kind === "org" && pickedOrg
                    ? [{ principalType: "org", principalId: pickedOrg.id }]
                    : [
                          ...picked.map((person) => ({
                              principalType: "user" as const,
                              principalId: person.id
                          })),
                          ...(groupId
                              ? [{ principalType: "group" as const, principalId: groupId }]
                              : [])
                      ];
            // One at a time so that one refusal - somebody who left, a group that
            // was deleted while the dialog was open - does not silently drop the rest.
            // Whoever was refused stays chosen, so trying again is one press.
            const refused = new Set<string>();
            for (const recipient of recipients) {
                const result = await shareItemAction({ ...common, ...recipient });
                if (!result.error) continue;
                failed = result.error;
                refused.add(recipient.principalId);
            }
            setPicked(picked.filter((person) => refused.has(person.id)));
            if (pickedOrg && !refused.has(pickedOrg.id)) setPickedOrg(null);
            if (!refused.has(groupId)) setGroupId("");
        }

        if (failed === null) setNote("");
        await reload();
        setError(failed);
        onChanged?.();
    }

    async function stop(holder: ItemShare) {
        if (!target) return;
        const result = await stopSharingAction(target.connectionId, holder.grantId);
        setError(result.error ?? null);
        await reload();
        onChanged?.();
    }

    async function withdraw(invite: PendingInvite) {
        if (!target) return;
        setLeavingInvite(invite.id);
        const result = await revokeInviteAction(target.connectionId, invite.id);
        setError(result.error ?? null);
        await reload();
        setLeavingInvite(null);
    }

    const preset = DRIVE_SHARE_PRESETS.find((one) => one.role === role) ?? DRIVE_SHARE_PRESETS[0];

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="min-w-0 break-words">
                        {t("peopleShare.title", { name: target.name })}
                    </DialogTitle>
                    <DialogDescription>
                        {target.isDir
                            ? t("peopleShare.whoeverYouNameCanOpen")
                            : t("peopleShare.whoeverYouNameCanOpen2")}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-3">
                    {outsideNotice && (
                        <p className="flex items-start gap-2 rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
                            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
                            <span className="min-w-0">
                                {t("peopleShare.outsideNotice", { org: context.orgName ?? "" })}
                            </span>
                        </p>
                    )}

                    <div className="flex flex-col gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">
                            {t("peopleShare.shareWith")}
                        </span>
                        <SegmentedControl<Kind>
                            aria-label={t("peopleShare.shareWith")}
                            value={kind}
                            onValueChange={(next) => {
                                setKind(next);
                                setError(null);
                                setInviteUrl(null);
                            }}
                            options={[
                                { value: "people", label: t("peopleShare.kind.people") },
                                {
                                    value: "org",
                                    label: t("peopleShare.kind.org"),
                                    disabled: !orgAllowed,
                                    title: orgAllowed ? undefined : reason
                                },
                                {
                                    value: "email",
                                    label: t("peopleShare.kind.email"),
                                    disabled: !emailAllowed,
                                    title: emailAllowed ? undefined : reason
                                }
                            ]}
                        />
                        {(!orgAllowed || !emailAllowed) && (
                            <p className="text-xs text-muted-foreground">{reason}</p>
                        )}
                    </div>

                    {kind === "people" && (
                        <>
                            <PeoplePicker
                                picked={picked}
                                onChange={setPicked}
                                exclude={alreadyHeld}
                                label={t("peopleShare.people")}
                                search={searchPeople}
                            />

                            {groupOptions.length > 0 && (
                                <label className="flex flex-col gap-1 text-sm">
                                    <span className="text-xs text-muted-foreground">
                                        {t("peopleShare.orAGroup")}
                                    </span>
                                    <Select
                                        value={groupId}
                                        onValueChange={setGroupId}
                                        placeholder={t("peopleShare.noGroup")}
                                        options={groupOptions.map((group) => ({
                                            value: group.id,
                                            label: group.unavailable
                                                ? `${group.name} - ${group.unavailable}`
                                                : group.name,
                                            disabled: group.unavailable !== undefined
                                        }))}
                                    />
                                </label>
                            )}
                        </>
                    )}

                    {kind === "org" && (
                        <OrgPicker
                            picked={pickedOrg}
                            onChange={setPickedOrg}
                            exclude={held("org")}
                            disabled={!orgAllowed}
                        />
                    )}

                    {kind === "email" && (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="text-xs text-muted-foreground">
                                {t("peopleShare.emailLabel")}
                            </span>
                            <Input
                                type="email"
                                value={email}
                                disabled={!emailAllowed}
                                onChange={(event) => setEmail(event.target.value)}
                                placeholder={t("peopleShare.emailPlaceholder")}
                            />
                            <span className="text-xs text-muted-foreground">
                                {t("peopleShare.emailHint")}
                            </span>
                        </label>
                    )}

                    <div className="flex flex-col gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">
                            {t("peopleShare.theyMay")}
                        </span>
                        <SegmentedControl<DriveShareRole>
                            aria-label={t("peopleShare.theyMay")}
                            value={role}
                            onValueChange={setRole}
                            options={DRIVE_SHARE_PRESETS.map((one) => ({
                                value: one.role,
                                label: t(PRESET_LABELS[one.id])
                            }))}
                        />
                        <p className="text-xs text-muted-foreground">
                            {t(PRESET_HINTS[preset.id])}
                        </p>
                        {target.isDir && (
                            <p className="text-xs text-muted-foreground">
                                {t("peopleShare.dropPointPrefix")}{" "}
                                <Link
                                    href="/drive/drop-points"
                                    className="text-primary hover:underline"
                                >
                                    {t("peopleShare.dropPointLink")}
                                </Link>
                            </p>
                        )}
                    </div>

                    <label className="flex flex-col gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">
                            {t("peopleShare.until")}
                        </span>
                        <ExpirySelect onChange={setExpiresAt} />
                    </label>

                    <label className="flex flex-col gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">
                            {t("peopleShare.aLineForThemOptional")}
                        </span>
                        <Input
                            value={note}
                            maxLength={DRIVE_GRANT_NOTE_MAX}
                            onChange={(event) => setNote(event.target.value)}
                            placeholder={t("peopleShare.whatThisIs")}
                        />
                    </label>

                    <div className="flex justify-end">
                        <Button onClick={() => void whileBusy(share)} disabled={busy || !ready}>
                            {busy && <Loader2 className="size-4 animate-spin" />}
                            {kind === "email" ? t("peopleShare.invite") : t("peopleShare.share")}
                        </Button>
                    </div>

                    {error && <p className="text-sm text-danger">{error}</p>}

                    {inviteUrl && (
                        <div className="flex flex-col gap-1 rounded-md border border-border p-2 text-sm">
                            <span className="text-xs text-muted-foreground">
                                {t("peopleShare.inviteLink")}
                            </span>
                            <div className="flex min-w-0 items-center gap-2">
                                <code className="min-w-0 flex-1 truncate text-xs" title={inviteUrl}>
                                    {inviteUrl}
                                </code>
                                <CopyButton value={inviteUrl} label={t("peopleShare.inviteLink")} />
                            </div>
                            <span className="text-xs text-muted-foreground">
                                {t("peopleShare.inviteSaved")}
                            </span>
                        </div>
                    )}

                    <div className="flex flex-col gap-2 border-t border-border pt-3">
                        <h3 className="text-xs font-medium text-muted-foreground">
                            {t("peopleShare.peopleWithAccess")}
                        </h3>
                        {holders === null ? (
                            <p className="text-sm text-muted-foreground">
                                {t("peopleShare.looking")}
                            </p>
                        ) : holders.length === 0 && invites.length === 0 ? (
                            <p className="text-sm text-muted-foreground">
                                {t("peopleShare.onlyYouSoFar")}
                            </p>
                        ) : (
                            <ul className="flex flex-col gap-1">
                                {holders.map((holder) => {
                                    // A grant with a date on it stops applying
                                    // when that date passes, and nothing sweeps
                                    // the table - so one that has says so rather
                                    // than sitting here as access somebody has.
                                    const lapsed =
                                        holder.expiresAt !== null &&
                                        new Date(holder.expiresAt).getTime() <= Date.now();
                                    return (
                                        <li
                                            key={holder.grantId}
                                            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-1"
                                        >
                                            {holder.type === "user" ? (
                                                <Avatar
                                                    person={{ id: holder.id, name: holder.name }}
                                                    size={24}
                                                />
                                            ) : (
                                                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
                                                    {holder.type === "org" ? (
                                                        <Building2 className="size-3.5" />
                                                    ) : (
                                                        <Users className="size-3.5" />
                                                    )}
                                                </span>
                                            )}
                                            <span
                                                className="min-w-0 flex-1 basis-32 truncate text-sm"
                                                title={holder.name}
                                            >
                                                {holder.name}
                                            </span>
                                            <Badge>{t(ROLE_LABELS[holder.role])}</Badge>
                                            {holder.blocked && (
                                                <Badge
                                                    variant="danger"
                                                    title={t("peopleShare.blockedTitle")}
                                                >
                                                    {t("peopleShare.blocked")}
                                                </Badge>
                                            )}
                                            {holder.expiresAt && (
                                                <Badge variant={lapsed ? "neutral" : "warning"}>
                                                    {lapsed
                                                        ? t("peopleShare.lapsed")
                                                        : t("peopleShare.until")}{" "}
                                                    {format.date(holder.expiresAt)}
                                                </Badge>
                                            )}
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                disabled={busy}
                                                title={t("peopleShare.stopSharing")}
                                                aria-label={t("peopleShare.stopWith", {
                                                    name: holder.name
                                                })}
                                                onClick={() => void whileBusy(() => stop(holder))}
                                            >
                                                <Trash2 className="size-4" />
                                            </Button>
                                        </li>
                                    );
                                })}
                                {invites.map((invite) => (
                                    <li
                                        key={invite.id}
                                        inert={leavingInvite === invite.id || undefined}
                                        className={cn(
                                            "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-1",
                                            leavingInvite === invite.id && removingRow
                                        )}
                                    >
                                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
                                            <Mail className="size-3.5" />
                                        </span>
                                        <span
                                            className="min-w-0 flex-1 basis-32 truncate text-sm"
                                            title={invite.email}
                                        >
                                            {invite.email}
                                        </span>
                                        <Badge>{t(ROLE_LABELS[invite.role])}</Badge>
                                        <Badge variant={invite.blocked ? "danger" : "warning"}>
                                            {invite.blocked
                                                ? t("peopleShare.blocked")
                                                : t("peopleShare.waiting")}
                                        </Badge>
                                        <CopyButton
                                            value={`${appUrl}/drive/invite/${invite.id}`}
                                            label={t("peopleShare.inviteLink")}
                                        />
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            disabled={busy}
                                            title={t("peopleShare.withdraw")}
                                            aria-label={t("peopleShare.withdrawNamed", {
                                                name: invite.email
                                            })}
                                            onClick={() => void whileBusy(() => withdraw(invite))}
                                        >
                                            <Trash2 className="size-4" />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
