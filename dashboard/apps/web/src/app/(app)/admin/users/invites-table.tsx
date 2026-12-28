"use client";

/**
 * The invitations nobody has claimed yet, as a table beside the people one:
 * searched, and each one changed (its role, another week), sent again or
 * revoked from the row.
 *
 * At most `INVITES_LISTED` are held, so the search runs over what is already
 * here and answers as it is typed; when more are waiting than that, the server
 * is asked too once typing pauses.
 */

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { RoleOption } from "@/lib/role-service";
import { useConfirm } from "@/components/confirm-dialog";
import type { InviteListItem } from "@/lib/invite-service";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    resendInviteAction,
    revokeInviteAction,
    searchInvitesAction,
    updateInviteAction
} from "./actions";
import { CalendarPlus, Mail, MoreHorizontal, Search, Send, Trash2, UserCog } from "lucide-react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    Select,
    cn,
    settingType,
    removingRow
} from "@polaris/ui";

export function InvitesTable({
    invites,
    waiting,
    roles,
    canSendMail,
    now
}: {
    invites: InviteListItem[];
    /** Every invitation nobody has claimed, held here or not. */
    waiting: number;
    roles: RoleOption[];
    canSendMail: boolean;
    now: number;
}) {
    const t = useTranslations("admin");
    const router = useRouter();
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const [query, setQuery] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const [editing, setEditing] = useState<InviteListItem | null>(null);

    const [found, setFound] = useState<{ query: string; invites: InviteListItem[] } | null>(null);
    const needle = query.trim().toLowerCase();
    const partial = waiting > invites.length;

    useEffect(() => {
        if (!partial || !needle) return;
        let current = true;
        const timer = setTimeout(() => {
            searchInvitesAction(needle)
                .then((result) => current && setFound({ query: needle, invites: result }))
                .catch(() => undefined);
        }, 350);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [partial, needle]);

    const shown = useMemo(() => {
        const held = invites.filter(
            (invite) =>
                !needle ||
                invite.email.toLowerCase().includes(needle) ||
                (invite.role ?? "").toLowerCase().includes(needle)
        );
        const extra =
            partial && needle && found?.query === needle
                ? found.invites.filter((invite) => !held.some((other) => other.id === invite.id))
                : [];
        return [...held, ...extra].filter((invite) => !hidden.has(invite.id));
    }, [invites, hidden, needle, partial, found]);

    async function revoke(invite: InviteListItem) {
        await confirm({
            title: t("users.invites.revokeTitle", { email: invite.email }),
            description: t("users.invites.hint"),
            confirmLabel: t("users.invites.revoke"),
            pendingLabel: t("users.invites.revoke"),
            danger: true,
            run: () => revokeNow(invite.id)
        });
    }

    // Access: the invite stays, dimmed, until the server has taken it back.
    async function revokeNow(id: string) {
        setError("");
        setLeavingId(id);
        try {
            await revokeInviteAction(id);
            setHidden((before) => new Set(before).add(id));
            router.refresh();
        } catch {
            setError(t("users.invites.changeFailed"));
        } finally {
            setLeavingId(null);
        }
    }

    async function run(work: () => Promise<{ error?: string; sendError?: string }>, done: string) {
        setError("");
        setNotice("");
        const result = await work().catch(() => ({ error: t("users.invites.changeFailed") }));
        if (result.error) return setError(result.error);
        if ("sendError" in result && result.sendError) setError(result.sendError);
        else setNotice(done);
        router.refresh();
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        className="ps-9"
                        placeholder={t("users.invites.search")}
                        aria-label={t("users.invites.search")}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                </div>
            </div>
            {!canSendMail ? (
                <p className={cn(settingType.hint, "flex items-center gap-1.5")}>
                    <Mail className="size-3.5 shrink-0" />
                    {t("users.invites.noMail")}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {notice ? (
                <p role="status" className={settingType.hint}>
                    {notice}
                </p>
            ) : null}
            <div className="overflow-hidden rounded-lg border border-border">
                <table className={cn(settingType.body, "w-full")}>
                    <thead
                        className={cn(
                            settingType.small,
                            "bg-surface/60 text-start text-muted-foreground"
                        )}
                    >
                        <tr>
                            <th className="w-full max-w-0 px-3 py-2 text-start font-medium">
                                {t("users.invites.columns.email")}
                            </th>
                            <th className="hidden px-3 py-2 text-start font-medium sm:table-cell">
                                {t("users.invites.columns.role")}
                            </th>
                            <th className="hidden px-3 py-2 text-start font-medium md:table-cell">
                                {t("users.invites.columns.status")}
                            </th>
                            <th className="hidden px-3 py-2 text-start font-medium lg:table-cell">
                                {t("users.invites.columns.expires")}
                            </th>
                            <th className="px-3 py-2">
                                <span className="sr-only">
                                    {t("users.invites.columns.actions")}
                                </span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={5}
                                    className="px-3 py-8 text-center text-muted-foreground"
                                >
                                    {waiting === 0
                                        ? t("users.invites.none")
                                        : t("users.invites.noMatch")}
                                </td>
                            </tr>
                        ) : (
                            shown.map((invite) => {
                                const expired = Date.parse(invite.expiresAt) <= now;
                                const status = expired ? (
                                    <Badge variant="danger">{t("users.invites.expired")}</Badge>
                                ) : invite.sentAt ? (
                                    <Badge variant="success">{t("users.invites.emailed")}</Badge>
                                ) : (
                                    <Badge variant="primary">{t("users.invites.pending")}</Badge>
                                );
                                return (
                                    <tr
                                        key={invite.id}
                                        inert={leavingId === invite.id || undefined}
                                        className={cn(
                                            "border-t border-border align-middle",
                                            leavingId === invite.id && removingRow
                                        )}
                                    >
                                        <td className="w-full max-w-0 px-3 py-2">
                                            <p className="truncate" title={invite.email}>
                                                {invite.email}
                                            </p>
                                            <p
                                                className={cn(
                                                    settingType.small,
                                                    "text-muted-foreground lg:hidden"
                                                )}
                                            >
                                                {invite.sentAt
                                                    ? t("users.invites.expiresEmailed", {
                                                          expires: format.dateTime(
                                                              invite.expiresAt
                                                          ),
                                                          sent: format.dateTime(invite.sentAt)
                                                      })
                                                    : t("users.invites.expires", {
                                                          expires: format.dateTime(invite.expiresAt)
                                                      })}
                                            </p>
                                            <p
                                                className={cn(
                                                    settingType.small,
                                                    "flex flex-wrap gap-1 text-muted-foreground"
                                                )}
                                            >
                                                <span className="contents md:hidden">{status}</span>
                                                {invite.role ? (
                                                    <span className="contents sm:hidden">
                                                        <Badge>{invite.role}</Badge>
                                                    </span>
                                                ) : null}
                                                <Badge>{t(`users.methods.${invite.method}`)}</Badge>
                                                {invite.needsPassword ? (
                                                    <Badge variant="warning">
                                                        {t("users.invites.oneTimePassword")}
                                                    </Badge>
                                                ) : null}
                                                {invite.restricted ? (
                                                    <Badge variant="warning">
                                                        {t("users.invites.limited")}
                                                    </Badge>
                                                ) : null}
                                                {invite.fromOrg ? (
                                                    <Badge>{t("users.invites.fromOrg")}</Badge>
                                                ) : null}
                                            </p>
                                        </td>
                                        <td className="hidden px-3 py-2 sm:table-cell">
                                            <span className="whitespace-nowrap">
                                                {invite.role ?? "-"}
                                            </span>
                                        </td>
                                        <td className="hidden px-3 py-2 md:table-cell">{status}</td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 lg:table-cell">
                                            {format.dateTime(invite.expiresAt)}
                                        </td>
                                        <td className="px-3 py-2 text-end">
                                            <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                    <Button
                                                        size="icon"
                                                        variant="ghost"
                                                        aria-label={t("users.invites.actionsFor", {
                                                            email: invite.email
                                                        })}
                                                    >
                                                        <MoreHorizontal className="size-4" />
                                                    </Button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end">
                                                    {!invite.fromOrg ? (
                                                        <DropdownMenuItem
                                                            onSelect={() => setEditing(invite)}
                                                        >
                                                            <UserCog className="size-4" />
                                                            {t("users.invites.changeRole")}
                                                        </DropdownMenuItem>
                                                    ) : null}
                                                    {!invite.fromOrg ? (
                                                        <DropdownMenuItem
                                                            onSelect={() =>
                                                                void run(
                                                                    () =>
                                                                        updateInviteAction({
                                                                            id: invite.id,
                                                                            extend: true
                                                                        }),
                                                                    t("users.invites.extended", {
                                                                        email: invite.email
                                                                    })
                                                                )
                                                            }
                                                        >
                                                            <CalendarPlus className="size-4" />
                                                            {t("users.invites.extend")}
                                                        </DropdownMenuItem>
                                                    ) : null}
                                                    {invite.method === "magic" &&
                                                    canSendMail &&
                                                    !invite.fromOrg ? (
                                                        <DropdownMenuItem
                                                            onSelect={() =>
                                                                void run(
                                                                    () =>
                                                                        resendInviteAction(
                                                                            invite.id
                                                                        ),
                                                                    t("users.invites.resent", {
                                                                        email: invite.email
                                                                    })
                                                                )
                                                            }
                                                        >
                                                            <Send className="size-4" />
                                                            {t("users.invites.resend")}
                                                        </DropdownMenuItem>
                                                    ) : null}
                                                    <DropdownMenuItem
                                                        onSelect={() => void revoke(invite)}
                                                    >
                                                        <Trash2 className="size-4" />
                                                        {t("users.invites.revoke")}
                                                    </DropdownMenuItem>
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
            {editing ? (
                <RoleDialog
                    invite={editing}
                    roles={roles}
                    onClose={() => setEditing(null)}
                    onSaved={(role) => {
                        setEditing(null);
                        setNotice(t("users.invites.roleChanged", { email: editing.email, role }));
                        router.refresh();
                    }}
                />
            ) : null}
            {confirmElement}
        </div>
    );
}

function RoleDialog({
    invite,
    roles,
    onClose,
    onSaved
}: {
    invite: InviteListItem;
    roles: RoleOption[];
    onClose: () => void;
    onSaved: (role: string) => void;
}) {
    const t = useTranslations("admin");
    const [role, setRole] = useState(invite.role ?? roles[0]?.name ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const unchanged = role === invite.role;

    async function save() {
        setBusy(true);
        setError("");
        const result = await updateInviteAction({ id: invite.id, role }).catch(() => ({
            error: t("users.invites.changeFailed")
        }));
        setBusy(false);
        if (result.error) return setError(result.error);
        onSaved(role);
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!busy && !unchanged && role) void save();
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{t("users.invites.changeRole")}</DialogTitle>
                        <DialogDescription>
                            {t("users.invites.changeRoleIntro", { email: invite.email })}
                        </DialogDescription>
                    </DialogHeader>
                    <Select
                        aria-label={t("users.invites.columns.role")}
                        value={role}
                        onValueChange={setRole}
                        options={roles.map((option) => ({
                            value: option.name,
                            label: option.name
                        }))}
                    />
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                            {t("users.invites.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            disabled={busy}
                            aria-disabled={busy || unchanged || !role}
                        >
                            {t("users.invites.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
