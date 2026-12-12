"use client";

/**
 * One person's access to the organization's things, and why they have it: each
 * share addressed to them, a team of theirs or their role, with the way to the
 * thing and, for a share to them by name, the button that takes it back.
 *
 * Read when the panel opens rather than with the page, so a roster of thousands
 * does not pay for every person's list. Removing is optimistic and comes back,
 * with the reason, if the server refuses (`revokeShareAction` checks again that
 * the caller may share the thing, as its own share dialog does).
 */

import { useEffect, useState } from "react";
import { ExternalLink, KeyRound, X } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { revokeShareAction } from "@/app/(app)/access-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { orgMemberAccessAction, type MemberAccessRow } from "@/app/(app)/account/organizations/actions";
import {
    Badge,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

export function MemberAccessButton({
    orgId,
    userId,
    name,
    roleName,
    canRevoke
}: {
    orgId: string;
    userId: string;
    name: string;
    roleName: string;
    canRevoke: boolean;
}) {
    const t = useTranslations("accountOrgs");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState<MemberAccessRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        let live = true;
        setError(null);
        void orgMemberAccessAction(orgId, userId)
            .catch(() => ({ error: t("errors.accessFailed"), rows: undefined }))
            .then((result) => {
                if (!live) return;
                if (result.error) setError(result.error);
                else setRows(result.rows ?? []);
            });
        return () => {
            live = false;
        };
    }, [open, orgId, userId, t]);

    async function revoke(row: MemberAccessRow) {
        const what = row.name ?? row.kind;
        const ok = await confirm({
            title: t("people.outside.revokeTitle", { what }),
            description: t("people.outside.revokeBody", { name }),
            confirmLabel: t("people.outside.revoke"),
            danger: true
        });
        if (!ok) return;
        const before = rows;
        setRows((current) => (current ?? []).filter((one) => one.grantId !== row.grantId));
        const result = await revokeShareAction(row.subject, row.subjectId, row.grantId).catch(() => ({
            error: t("people.outside.revokeFailed")
        }));
        if (result.error) {
            setRows(before);
            toast.show({ title: result.error });
            return;
        }
        toast.show({ title: t("people.outside.revoked") });
    }

    const via = (row: MemberAccessRow) =>
        row.via === "team"
            ? t("people.access.viaTeam", { name: row.viaName ?? "" })
            : row.via === "role"
              ? t("people.access.viaRole", { name: row.viaName ?? roleName })
              : t("people.access.viaPerson");

    return (
        <>
            <button
                type="button"
                aria-label={`${t("people.access.open")}: ${name}`}
                title={t("people.access.open")}
                className="text-muted-foreground hover:bg-muted hover:text-foreground rounded p-1 transition-colors"
                onClick={() => setOpen(true)}
            >
                <KeyRound className="size-4 shrink-0" />
            </button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-lg">
                    {confirmElement}
                    <DialogHeader>
                        <DialogTitle className="truncate" title={t("people.access.title", { name })}>
                            {t("people.access.title", { name })}
                        </DialogTitle>
                        <DialogDescription>{t("people.access.hint")}</DialogDescription>
                    </DialogHeader>
                    <p className={settingType.body}>{t("people.access.role", { role: roleName })}</p>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : rows === null ? (
                        <ul className="flex flex-col gap-2" aria-busy="true" aria-label={t("people.access.loading")}>
                            {[0, 1, 2].map((one) => (
                                <li key={one} className="bg-muted h-8 animate-pulse rounded-md" />
                            ))}
                        </ul>
                    ) : rows.length === 0 ? (
                        <p className={settingType.hint}>{t("people.access.empty")}</p>
                    ) : (
                        <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
                            {rows.map((row) => {
                                const what = row.name ?? row.kind;
                                return (
                                    <li key={row.grantId} className="hover:bg-muted flex min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-1.5">
                                        <span className="flex min-w-0 flex-[1_1_12rem] flex-col">
                                            <span className={cn(settingType.body, "truncate")} title={`${what} - ${row.kind}`}>
                                                {row.name ?? (row.kind || t("people.access.unnamed"))}
                                            </span>
                                            <span className={cn(settingType.hint, "truncate")} title={via(row)}>
                                                {row.name ? `${row.kind} · ` : ""}
                                                {via(row)}
                                            </span>
                                        </span>
                                        <Badge variant="neutral">{row.capability}</Badge>
                                        {row.href ? (
                                            <a
                                                href={row.href}
                                                className="text-muted-foreground hover:text-foreground rounded p-1"
                                                aria-label={`${t("people.outside.open")}: ${what}`}
                                                title={t("people.outside.open")}
                                            >
                                                <ExternalLink className="size-4 shrink-0" />
                                            </a>
                                        ) : null}
                                        {canRevoke && row.via === "person" ? (
                                            <button
                                                type="button"
                                                className="text-muted-foreground hover:bg-danger-soft hover:text-danger rounded p-1 transition-colors"
                                                aria-label={t("people.outside.revokeLabel", { name, what })}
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
                </DialogContent>
            </Dialog>
        </>
    );
}
