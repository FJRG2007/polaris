"use client";

/**
 * What was done to the machines, newest first: what, to which one, by whom and
 * how it ended. One machine's or everybody's, a page at a time, read again on
 * its own while something is still running.
 */

import { useVmT } from "./i18n";
import { Badge, Button } from "@polaris/ui";
import * as actions from "../actions/machines";
import { hostUi } from "@polaris/app-host/client";
import type { OperationView } from "../lib/service";
import { useCallback, useEffect, useState } from "react";

const RUNNING_MS = 3_000;
const QUIET_MS = 20_000;

const ACTIONS = [
    "create",
    "start",
    "stop",
    "restart",
    "pause",
    "resume",
    "copy",
    "move",
    "resize",
    "delete",
    "snapshot-create",
    "snapshot-restore",
    "snapshot-delete",
    "schedule",
    "command",
    "file-write",
    "file-delete",
    "backup",
    "backup-restore"
] as const;
const FAILURES = ["unreachable", "untrusted", "notFound", "conflict", "refused", "timeout", "pinMismatch"] as const;

type VmT = ReturnType<typeof useVmT>;

function actionLabel(t: VmT, action: string): string {
    const known = ACTIONS.find((one) => one === action);
    return known ? t(`activity.actions.${known}`) : action;
}

function failureLabel(t: VmT, failure: string): string {
    const known = FAILURES.find((one) => one === failure);
    if (known) return t(`engine.${known}`);
    return t(failure === "interrupted" ? "activity.interrupted" : "activity.failedOther");
}

export function ActivityList({ connectionId, instance, onError }: { connectionId?: string; instance?: string; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [rows, setRows] = useState<OperationView[] | null>(null);
    const [more, setMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const filter = { ...(connectionId ? { connectionId } : {}), ...(instance ? { instance } : {}) };

    const read = useCallback(async () => {
        const answer = await actions.operationsAction(filter);
        if (!answer.ok) return onError(answer.error);
        onError(null);
        // The first page is read again; pages opened after it stay as they were.
        setRows((before) => {
            const fresh = new Set(answer.operations.map((one) => one.id));
            const last = answer.operations.at(-1);
            const older = (before ?? []).filter((one) => !fresh.has(one.id) && last && one.startedAt < last.startedAt);
            if (older.length === 0) setMore(answer.more);
            return [...answer.operations, ...older];
        });
    }, [connectionId, instance]); // eslint-disable-line react-hooks/exhaustive-deps

    const running = rows?.some((one) => one.status === "running") ?? false;
    useEffect(() => {
        void read();
        const timer = window.setInterval(() => document.visibilityState === "visible" && void read(), running ? RUNNING_MS : QUIET_MS);
        return () => window.clearInterval(timer);
    }, [read, running]);

    const loadMore = async () => {
        const last = rows?.at(-1);
        if (!last || loading) return;
        setLoading(true);
        const answer = await actions.operationsAction({ ...filter, before: { at: last.startedAt, id: last.id } });
        setLoading(false);
        if (!answer.ok) return onError(answer.error);
        setRows((before) => [...(before ?? []), ...answer.operations]);
        setMore(answer.more);
    };

    if (rows === null) return <div className="h-40 animate-pulse rounded-md bg-muted" />;
    if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("activity.empty")}</p>;
    return (
        <div className="flex flex-col gap-3">
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {rows.map((one) => {
                    const action = actionLabel(t, one.action);
                    const failure = one.failure ? failureLabel(t, one.failure) : null;
                    const who = one.automatic ? t("activity.byPolaris") : (one.by ?? t("activity.byGone"));
                    return (
                        <li key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                            <div className="min-w-0 flex-1 basis-48">
                                <p className="truncate" title={[action, one.instance, one.subject].filter(Boolean).join(" - ")}>
                                    <span className="font-medium">{action}</span>
                                    {!instance && <span> {one.instance}</span>}
                                    {one.subject && one.subject !== "idle" && <span className="text-muted-foreground">{one.action === "copy" || one.action === "move" ? ` -> ${one.subject}` : ` ${one.subject}`}</span>}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                    {one.subject === "idle" ? t("activity.unused") : who} <span aria-hidden>-</span> <hostUi.relativeTime.RelativeTime iso={one.startedAt} />
                                </p>
                                {failure && <p className="text-xs text-danger-ink">{failure}</p>}
                            </div>
                            <Badge variant={one.status === "failed" ? "danger" : one.status === "running" ? "warning" : "success"}>{t(`activity.status.${one.status}`)}</Badge>
                        </li>
                    );
                })}
            </ul>
            {more && (
                <Button variant="outline" size="sm" className="self-center" onClick={() => void loadMore()} disabled={loading}>
                    {t("activity.more")}
                </Button>
            )}
        </div>
    );
}
