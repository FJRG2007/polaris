"use client";

/** Backups and exports kept on the router, made on demand. */

import { openLockScreen } from "@/lib/router/locked-answer";
import * as reads from "../reads";
import * as actions from "./system-actions";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { formatBytes } from "@polaris/core";
import { ReadFailure } from "../read-failure";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { NoticeLine, type Notice } from "./system-notice";
import { BACKUPS_KEPT, type BackupKind } from "@/lib/router/equipment/system";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Download, FileText, HardDrive, Trash2 } from "lucide-react";

export function SystemBackups({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        `router:system:backups:${routerId}`,
        () => reads.listBackupsAction({ routerId }),
        t("errors.generic")
    );
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice>(null);
    const files = read.data?.files ?? null;

    async function make(kind: BackupKind) {
        if (busy) return;
        setBusy(kind);
        const answer = await actions
            .createBackupAction({ routerId, kind })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        read.set({ files: answer.files });
        setNotice({ tone: "success", text: t("equipment.system.backupMade") });
    }

    async function remove(name: string) {
        const yes = await confirm({
            title: t("equipment.system.removeBackupTitle", { name }),
            description: t("equipment.system.removeBackupBody"),
            confirmLabel: t("remove"),
            danger: true
        });
        if (!yes) return;
        const answer = await actions
            .removeBackupAction({ routerId, name })
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        read.set({ files: answer.files });
    }

    async function download(name: string) {
        const response = await fetch(
            `/api/router/equipment/${encodeURIComponent(routerId)}/backup?name=${encodeURIComponent(name)}`,
            { cache: "no-store" }
        ).catch(() => null);
        if (!response?.ok) {
            const body = (await response?.json().catch(() => null)) as { error?: string } | null;
            openLockScreen(response?.status, body);
            return setNotice({ tone: "danger", text: body?.error ?? t("errors.generic") });
        }
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        URL.revokeObjectURL(url);
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-xs text-muted-foreground">
                {t("equipment.system.backupsHint", { kept: BACKUPS_KEPT })}
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
                <ui.Button
                    size="sm"
                    aria-disabled={busy !== null}
                    onClick={() => void make("backup")}
                >
                    <HardDrive className="size-4" aria-hidden />
                    {t("equipment.system.makeBackup")}
                </ui.Button>
                <ui.Button
                    size="sm"
                    variant="outline"
                    aria-disabled={busy !== null}
                    onClick={() => void make("export")}
                >
                    <FileText className="size-4" aria-hidden />
                    {t("equipment.system.makeExport")}
                </ui.Button>
            </div>
            <NoticeLine notice={notice} />
            <ReadFailure error={read.error} onRetry={read.reload} />
            {files === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : files.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("equipment.system.noBackups")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                    {files.map((file) => (
                        <li
                            key={file.name}
                            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2"
                        >
                            <span className="min-w-0 truncate font-mono text-sm" title={file.name}>
                                {file.name}
                            </span>
                            <ui.Badge>{t(`equipment.system.kinds.${file.kind}`)}</ui.Badge>
                            <span className="text-xs text-muted-foreground tabular-nums">
                                {formatBytes(file.size)}
                            </span>
                            <div className="ms-auto flex shrink-0 gap-1">
                                {file.kind === "export" ? (
                                    <ui.Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("equipment.system.download")}
                                        title={t("equipment.system.download")}
                                        onClick={() => void download(file.name)}
                                    >
                                        <Download className="size-4" aria-hidden />
                                    </ui.Button>
                                ) : null}
                                <ui.Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("remove")}
                                    title={t("remove")}
                                    onClick={() => void remove(file.name)}
                                >
                                    <Trash2 className="size-4" aria-hidden />
                                </ui.Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {confirmElement}
        </div>
    );
}
