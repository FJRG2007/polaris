"use client";

/**
 * One protected thing: its copies, and where each one landed.
 *
 * The per-destination status is the whole point of this screen. A backup whose
 * bucket copy failed while its local copy landed is still restorable, and saying
 * only "partial" would leave somebody guessing which half they still have.
 *
 * Restoring is destructive and says so before it runs. Downloading is not, so it
 * is one press - the one thing somebody reaching for a backup at 3am should not
 * have to think about. The copies themselves are `CopiesTable`.
 */

import Link from "next/link";
import { readJson, readReasonText } from "@/lib/read-json";
import { kindLabel } from "@/lib/backups/words";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ResourceDetail } from "../types";
import { useDisplayFormat } from "@/components/display-format";
import { CopiesTable } from "./copies-table";
import { BackupRunProgress } from "../backup-run-progress";
import { backUpNowAction, restoreAction } from "../actions";
import { ArrowLeft, HardDriveDownload, Loader2 } from "lucide-react";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Skeleton
} from "@polaris/ui";

/** How often the page is read again while a backup is in progress. */
const POLL_MS = 2_000;

/** How long after it ends a run stays on the page, for a reload that comes late. */
const LINGER_MS = 10 * 60_000;

export function ResourceDetailView({ resourceId }: { resourceId: string }) {
    const t = useTranslations("backups");
    const tc = useTranslations("components");
    const tcommon = useTranslations("common");
    const format = useDisplayFormat();
    const [detail, setDetail] = useState<ResourceDetail | null>(null);
    const [missing, setMissing] = useState(false);
    const [busy, setBusy] = useState(false);
    /** Runs that ended here: the copies table reads itself again after each. */
    const [runs, setRuns] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [restoring, setRestoring] = useState<{ copyId: string; where: string } | null>(null);

    // Read the way the console reads: a session that has run out is answered with
    // the sign-in page, which `json()` throws on - and a throw inside this effect
    // is what takes the page down rather than showing that it has nothing to draw.
    const load = useCallback(async () => {
        const result = await readJson<ResourceDetail>(`/api/backups/resources/${resourceId}`);
        if (result.ok) {
            setDetail(result.value);
            setError(null);
            return;
        }
        // A row somebody deleted in another tab is gone, not broken.
        if (result.status === 404) setMissing(true);
        else setError(readReasonText(tc, result.reason));
    }, [resourceId, tc]);

    useEffect(() => {
        void load();
    }, [load]);

    // The one still going, else the last to end: a restore keeps a copy of what was there
    // first, which starts later and ends sooner than the restore itself.
    const shown = detail?.jobs.filter((job) => job.type === "backup" || job.type === "restore");
    const latest =
        shown?.find((job) => job.status === "running") ??
        [...(shown ?? [])].sort((a, b) =>
            (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "")
        )[0] ??
        null;
    const running = latest?.status === "running";

    // While a backup runs - started here, in another tab or by the schedule - the
    // page reads itself again every few seconds, so the bar moves and the end of
    // the run shows without a reload. When it ends the copies are read once more.
    useEffect(() => {
        if (!running && !busy) return;
        const timer = setInterval(() => void load(), POLL_MS);
        return () => clearInterval(timer);
    }, [running, busy, load]);
    const wasRunning = useRef(false);
    useEffect(() => {
        if (wasRunning.current && !running) setRuns((count) => count + 1);
        wasRunning.current = running;
    }, [running]);

    async function onBackUpNow() {
        setBusy(true);
        setError(null);
        const result = await backUpNowAction(resourceId);
        setBusy(false);
        setRuns((count) => count + 1);
        await load();
        if (result.error) setError(result.error);
    }

    async function onRestore() {
        if (!restoring) return;
        const target = restoring;
        setRestoring(null);
        setBusy(true);
        setError(null);
        const result = await restoreAction({ copyId: target.copyId, confirm: true });
        setBusy(false);
        setRuns((count) => count + 1);
        await load();
        if (result.error) setError(result.error);
    }

    if (missing) {
        return (
            <Card>
                <CardBody className="flex flex-col items-start gap-3 py-10">
                    <p className="text-sm text-muted-foreground">{t("detail.gone")}</p>
                    <Button asChild variant="ghost" size="sm">
                        <Link data-swipe-back href="/apps/backups">
                            <ArrowLeft className="size-4" />
                            {t("detail.backToList")}
                        </Link>
                    </Button>
                </CardBody>
            </Card>
        );
    }

    const resource = detail?.resource;

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    {resource ? (
                        <>
                            <h1
                                className="truncate text-[1.0625rem] font-semibold tracking-tight"
                                title={resource.name}
                            >
                                {resource.name}
                            </h1>
                            <p className="text-xs text-muted-foreground">
                                {kindLabel(t, resource.kind, resource.kindLabel)}
                                {resource.planName
                                    ? ` - ${resource.planName}`
                                    : ` - ${t("detail.onDemand")}`}
                                {resource.nextDueAt
                                    ? ` - ${t("detail.next", { when: format.dateTime(resource.nextDueAt) })}`
                                    : ""}
                            </p>
                        </>
                    ) : (
                        <Skeleton className="h-7 w-56" />
                    )}
                </div>
                <div className="flex items-center gap-2">
                    <Button asChild variant="ghost" size="sm">
                        <Link data-swipe-back href="/apps/backups">
                            <ArrowLeft className="size-4" />
                            {t("detail.back")}
                        </Link>
                    </Button>
                    <Button
                        size="sm"
                        onClick={() => void onBackUpNow()}
                        disabled={busy || !resource}
                    >
                        {busy ? (
                            <Loader2 className="size-4 animate-spin" />
                        ) : (
                            <HardDriveDownload className="size-4" />
                        )}
                        {t("table.backUp")}
                    </Button>
                </div>
            </div>

            {error ? <p className="text-sm text-danger">{error}</p> : null}
            {resource?.lastStatus === "partial" ? (
                <p className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs text-warning-ink">
                    {t("detail.partial")}
                </p>
            ) : null}

            {latest &&
            (running ||
                (latest.finishedAt &&
                    Date.now() - new Date(latest.finishedAt).getTime() < LINGER_MS)) ? (
                <Card>
                    <CardBody>
                        <BackupRunProgress job={latest} />
                    </CardBody>
                </Card>
            ) : null}

            {resource ? (
                <CopiesTable
                    resourceId={resourceId}
                    resourceName={resource.name}
                    runs={runs}
                    canRestore={resource.canRestore}
                    onRestore={(copyId, where) => setRestoring({ copyId, where })}
                    onChanged={load}
                />
            ) : (
                <Skeleton className="h-40 w-full" />
            )}

            {resource && !resource.canRestore ? (
                <p className="text-xs text-muted-foreground">
                    {resource.kind === "polaris-database"
                        ? t("detail.noRestorePolaris")
                        : t("detail.noRestore")}
                </p>
            ) : null}

            {restoring ? (
                <Dialog open onOpenChange={(open) => !open && setRestoring(null)}>
                    <DialogContent className="max-w-md">
                        <DialogHeader>
                            <DialogTitle>{t("detail.restoreTitle")}</DialogTitle>
                            <DialogDescription>
                                {t("detail.restoreBody", { where: restoring.where })}{" "}
                                {resource?.restoreNote
                                    ? resource.restoreNote
                                    : resource?.kind === "managed-database" ||
                                        resource?.kind === "external-database"
                                      ? t("detail.restoreDatabase")
                                      : t("detail.restoreReplace")}
                            </DialogDescription>
                        </DialogHeader>
                        <div className="flex flex-wrap justify-end gap-2">
                            <DialogClose asChild>
                                <Button variant="ghost">{tcommon("actions.cancel")}</Button>
                            </DialogClose>
                            <Button variant="danger" onClick={() => void onRestore()}>
                                {t("detail.restore")}
                            </Button>
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}
