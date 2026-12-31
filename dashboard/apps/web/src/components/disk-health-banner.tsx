"use client";

/**
 * A disk in a machine Polaris manages is failing.
 *
 * Shown on every screen to whoever manages the system, above the room-left
 * warning: a disk that reports errors is the one warning that has to be seen
 * before the machine stops. Names the machine and says, per disk, what is wrong
 * and what to do. The button copies Polaris's own data off this machine at once
 * (Backups is the administrators' app, so it is offered to them only).
 *
 * Hidden once dismissed, in every tab and after a restart, until what it says
 * changes: a disk whose count of errors stays put is the same disk, and one
 * that gets worse is shown again. Read again the moment the disk health watch
 * keeps a reading that changes what this says.
 */

import { z } from "zod";
import Link from "next/link";
import * as polls from "./shared-polls";
import { Button, cn } from "@polaris/ui";
import { useCallback, useEffect, useState } from "react";
import { HardDriveDownload, Loader2, X } from "lucide-react";
import { useLiveRead } from "@/components/use-live-resource";
import { useNoticeFrames } from "@/components/use-notice-frames";
import { announcedFrom, isNews } from "@/lib/disk-health/assess";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useConfirm } from "@/components/confirm-dialog";
import {
    copyOwnDataAction,
    repairDiskAction,
    type DiskHealthAlert
} from "@/app/(app)/disk-alert-actions";

/** A disk does not change between two glances. */
const REFRESH_MS = 5 * 60_000;
const DISMISSED = "polaris.diskHealth.dismissed.v3";
/** The machines kept as dismissed: enough for every machine, never a growing list. */
const KEEP = 32;

const announcedSchema = z.object({
    levels: z.record(z.string(), z.enum(["warning", "critical"])),
    values: z.record(z.string(), z.number().nullable()).optional(),
    at: z.number()
});
const dismissedSchema = z.record(z.string(), announcedSchema);
type Dismissed = z.infer<typeof dismissedSchema>;

function dismissedNow(): Dismissed {
    try {
        const parsed = dismissedSchema.safeParse(
            JSON.parse(localStorage.getItem(DISMISSED) ?? "{}")
        );
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/** Shown unless dismissed for what it says now: a new finding, a worse level or a grown count brings it back. */
const stillDismissed = (alert: DiskHealthAlert, dismissed: Dismissed) => {
    const seen = dismissed[alert.machine];
    return seen !== undefined && !isNews(alert.findings ?? [], seen);
};

export function DiskHealthBanner() {
    const t = useTranslations("components");
    const [dismissed, setDismissed] = useState<Dismissed>({});
    useEffect(() => setDismissed(dismissedNow()), []);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ text: string; ok: boolean; machine: string } | null>(null);
    const [repairing, setRepairing] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    const load = useCallback(() => polls.diskHealth(), []);
    const { data, refresh } = useLiveRead<DiskHealthAlert[]>({
        load,
        cacheKey: "disk-health",
        intervalMs: REFRESH_MS
    });
    useNoticeFrames("disk", refresh);

    const shown = (data ?? []).filter((one) => !stillDismissed(one, dismissed));
    if (shown.length === 0) return null;

    const dismiss = (alert: DiskHealthAlert) => {
        const others = Object.entries(dismissed).filter(([machine]) => machine !== alert.machine);
        const next: Dismissed = Object.fromEntries([
            ...others.slice(-(KEEP - 1)),
            [alert.machine, announcedFrom(alert.findings ?? [], Date.now())]
        ]);
        setDismissed(next);
        try {
            localStorage.setItem(DISMISSED, JSON.stringify(next));
        } catch {
            // Private mode: it is hidden for as long as the page lives.
        }
    };

    const copy = async () => {
        setBusy(true);
        const result = await copyOwnDataAction().catch(() => ({
            started: false,
            error: t("diskHealth.copyFailed")
        }));
        setBusy(false);
        setSaid(
            result.started
                ? {
                      text: t(
                          "offsite" in result && result.offsite
                              ? "diskHealth.copied"
                              : "diskHealth.copiedLocal"
                      ),
                      ok: true,
                      machine: "local"
                  }
                : {
                      text: result.error ?? t("diskHealth.copyFailed"),
                      ok: false,
                      machine: "local"
                  }
        );
    };

    const repair = async ({ machine, name }: DiskHealthAlert) => {
        const sure = await confirm({
            title: t("diskHealth.repair.title", { name }),
            description: t("diskHealth.repair.description"),
            confirmLabel: t("diskHealth.repair.confirm")
        });
        if (!sure) return;
        setRepairing(machine);
        const { error } = await repairDiskAction(machine).catch(() => ({
            error: t("diskHealth.repair.unreachable")
        }));
        setRepairing(null);
        setSaid({ text: error ?? t("diskHealth.repair.scheduled"), ok: !error, machine });
    };

    return (
        <div className="flex flex-col gap-2">
            {confirmDialog}
            {shown.map((alert) => {
                const critical = alert.level === "critical";
                return (
                    <div
                        key={alert.machine}
                        role="alert"
                        className={cn(
                            "flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-lg border px-2.5 py-1.5 text-sm sm:gap-y-2 sm:px-3 sm:py-2",
                            critical
                                ? "border-danger-edge bg-danger-soft text-danger-ink"
                                : "border-warning-edge bg-warning-soft text-warning-ink"
                        )}
                    >
                        <HardDriveDownload className="mt-0.5 size-4 shrink-0" aria-hidden />
                        <div className="min-w-0 grow basis-56">
                            <p className="font-medium">{alert.name}</p>
                            <ul className="mt-0.5 list-disc ps-4 text-xs">
                                {alert.lines.map((line) => (
                                    <li key={line} className="break-words">
                                        {line}
                                    </li>
                                ))}
                            </ul>
                            <p className="mt-1 text-xs font-medium">{alert.action}</p>
                            {said && alert.machine === said.machine ? (
                                <p className={cn("mt-1 text-xs", said.ok ? "" : "font-medium")}>
                                    {said.text}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                            {alert.canBackup ? (
                                <>
                                    {alert.machine === "local" ? (
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            disabled={busy}
                                            onClick={() => void copy()}
                                        >
                                            {busy ? (
                                                <Loader2
                                                    className="size-4 shrink-0 animate-spin"
                                                    aria-hidden
                                                />
                                            ) : null}
                                            {busy ? t("diskHealth.copying") : t("diskHealth.copy")}
                                        </Button>
                                    ) : null}
                                    <Button size="sm" variant="secondary" asChild>
                                        <Link href="/apps/backups">{t("diskHealth.backups")}</Link>
                                    </Button>
                                </>
                            ) : null}
                            {alert.canRepair ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={repairing === alert.machine}
                                    onClick={() => void repair(alert)}
                                >
                                    {repairing === alert.machine ? (
                                        <Loader2
                                            className="size-4 shrink-0 animate-spin"
                                            aria-hidden
                                        />
                                    ) : null}
                                    {t("diskHealth.repair.button")}
                                </Button>
                            ) : null}
                            <Button size="sm" variant="ghost" asChild>
                                <Link href={`/apps/servers/${encodeURIComponent(alert.machine)}`}>
                                    {t("diskHealth.details")}
                                </Link>
                            </Button>
                            <button
                                type="button"
                                aria-label={t("diskHealth.dismiss")}
                                title={t("diskHealth.dismiss")}
                                className="rounded p-1 opacity-70 hover:opacity-100"
                                onClick={() => dismiss(alert)}
                            >
                                <X className="size-4 shrink-0" aria-hidden />
                            </button>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
