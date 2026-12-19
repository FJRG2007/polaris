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
 * Hidden in this browser once dismissed, until what it says changes (a count
 * that grows, a new finding, a level that gets worse). Read again
 * the moment the disk health watch keeps a reading that changes what this says.
 */

import Link from "next/link";
import * as polls from "./shared-polls";
import { Button, cn } from "@polaris/ui";
import { useCallback, useEffect, useState } from "react";
import { HardDriveDownload, Loader2, X } from "lucide-react";
import { useLiveRead } from "@/components/use-live-resource";
import { useNoticeFrames } from "@/components/use-notice-frames";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { copyOwnDataAction, type DiskHealthAlert } from "@/app/(app)/disk-alert-actions";

/** A disk does not change between two glances. */
const REFRESH_MS = 5 * 60_000;
const DISMISSED = "polaris.diskHealth.dismissed";

function dismissedKeys(): string[] {
    try {
        const raw = localStorage.getItem(DISMISSED);
        const parsed = raw ? (JSON.parse(raw) as unknown) : [];
        return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === "string") : [];
    } catch {
        return [];
    }
}

/** What a dismissal stands for: this machine saying exactly this. */
const alertKey = (alert: DiskHealthAlert) => [alert.machine, alert.level, ...alert.lines].join("\n");

export function DiskHealthBanner() {
    const t = useTranslations("components");
    const [dismissed, setDismissed] = useState<string[]>([]);
    useEffect(() => setDismissed(dismissedKeys()), []);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null);

    const load = useCallback(() => polls.diskHealth(), []);
    const { data, refresh } = useLiveRead<DiskHealthAlert[]>({
        load,
        cacheKey: "disk-health",
        intervalMs: REFRESH_MS
    });
    useNoticeFrames("disk", refresh);

    const shown = (data ?? []).filter((one) => !dismissed.includes(alertKey(one)));
    if (shown.length === 0) return null;

    const dismiss = (alert: DiskHealthAlert) => {
        // Only what is on screen now is kept, so the list never outgrows the alerts.
        const current = new Set((data ?? []).map(alertKey));
        const next = [...dismissed.filter((key) => current.has(key)), alertKey(alert)];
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
                      ok: true
                  }
                : { text: result.error ?? t("diskHealth.copyFailed"), ok: false }
        );
    };

    return (
        <div className="flex flex-col gap-2">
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
                            {said && alert.machine === "local" ? (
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
