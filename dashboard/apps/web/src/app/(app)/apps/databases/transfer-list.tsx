"use client";

/**
 * The moves of data under way, and the ones that ended since the screen was
 * opened: what goes where, the step it is on and how much has arrived. Read
 * again every few seconds while one runs, and not at all while none does.
 */

import Link from "next/link";
import { X } from "lucide-react";
import { formatBytes } from "@polaris/core";
import { transferList } from "./databases-polls";
import { Button, ProgressBar } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TransferView } from "@/lib/database-ops/transfer";
import { useTranslations } from "@/components/i18n/i18n-provider";

const POLL_MS = 3000;

export function TransferList({
    started,
    onFinished
}: {
    /** Goes up when one is started, so it shows at once. */
    started: number;
    /** One ended: the list of databases may have a new row. */
    onFinished: () => void;
}) {
    const t = useTranslations("databases");
    const [rows, setRows] = useState<TransferView[]>([]);
    const [watched, setWatched] = useState<readonly string[]>([]);
    const [dismissed, setDismissed] = useState<readonly string[]>([]);

    const load = useCallback(async () => {
        const result = await transferList().catch(() => null);
        if (result && "transfers" in result) setRows(result.transfers);
    }, []);

    useEffect(() => {
        void load();
    }, [load, started]);

    const running = rows
        .filter((row) => row.status === "running")
        .map((row) => row.id)
        .join(",");
    const before = useRef("");
    useEffect(() => {
        const ids = running ? running.split(",") : [];
        const ended = before.current.split(",").some((id) => id && !ids.includes(id));
        before.current = running;
        if (ended) onFinished();
        if (ids.length === 0) return;
        setWatched((known) => [...new Set([...known, ...ids])]);
        const timer = setInterval(() => void load(), POLL_MS);
        return () => clearInterval(timer);
    }, [running, load, onFinished]);

    const shown = rows.filter(
        (row) =>
            !dismissed.includes(row.id) && (row.status === "running" || watched.includes(row.id))
    );
    if (shown.length === 0) return null;

    return (
        <ul className="flex shrink-0 flex-col gap-2" aria-label={t("transfer.list")}>
            {shown.map((row) => (
                <li
                    key={row.id}
                    className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border px-3 py-2 text-sm"
                >
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium">
                            {t("transfer.route", { source: row.source, target: row.target })}
                        </span>
                        {row.status !== "running" && (
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("transfer.dismiss")}
                                title={t("transfer.dismiss")}
                                onClick={() => setDismissed((known) => [...known, row.id])}
                            >
                                <X className="size-4" />
                            </Button>
                        )}
                    </div>
                    {row.status === "running" ? (
                        <>
                            <ProgressBar
                                className="h-1"
                                aria-label={t(`transfer.steps.${row.step}`)}
                                value={
                                    row.totalBytes
                                        ? Math.min(
                                              100,
                                              Math.floor((row.doneBytes / row.totalBytes) * 100)
                                          )
                                        : null
                                }
                            />
                            <p className="text-xs text-muted-foreground" aria-live="polite">
                                {t(`transfer.steps.${row.step}`)}
                                {row.doneBytes > 0 && ` - ${formatBytes(BigInt(row.doneBytes))}`}
                            </p>
                        </>
                    ) : row.status === "failed" ? (
                        <p role="alert" className="text-danger">
                            {row.error}
                        </p>
                    ) : (
                        <p className="text-success">{t("transfer.finished")}</p>
                    )}
                    {row.backupId && row.status !== "running" && (
                        <Link
                            href={`/apps/backups/${row.backupId}`}
                            className="self-start text-xs text-primary hover:underline"
                        >
                            {t("transfer.before")}
                        </Link>
                    )}
                </li>
            ))}
        </ul>
    );
}
