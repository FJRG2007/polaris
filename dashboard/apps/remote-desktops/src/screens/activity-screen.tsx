"use client";

/**
 * The connection log: `/remote-desktops/activity`, for the app's
 * administrators. Who opened which computer, when, how it went and for how
 * long, and who saved or forgot a login for one, newest first, fifty at a time.
 */

import Link from "next/link";
import { unwrap, useRemoteT } from "./i18n";
import { ListEnd } from "./list-end";
import { useCallback, useState } from "react";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import { ArrowLeft, History } from "lucide-react";
import type { SessionRow } from "../model/computers";
import { Button, EmptyState, PageHeader, Skeleton } from "@polaris/ui";

interface Page {
    rows: SessionRow[];
    next: string | null;
}

function minutes(row: SessionRow): number | null {
    if (!row.connectedAt || !row.endedAt) return null;
    // Ended where it was last seen with no report after connecting: its length is not known.
    if (Date.parse(row.endedAt) <= Date.parse(row.connectedAt)) return null;
    return Math.max(1, Math.round((Date.parse(row.endedAt) - Date.parse(row.connectedAt)) / 60_000));
}

export function ActivityScreen() {
    const t = useRemoteT();
    const load = useCallback(() => unwrap(() => actions.listSessionsAction({ cursor: null }), t("errors.loadFailed")), [t]);
    const reading = hostUi.liveRead.useLiveRead<Page>({ cacheKey: "remote-desktops:activity", load, intervalMs: 30_000 });
    const [older, setOlder] = useState<{ from: Page; rows: SessionRow[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState<string | null>(null);
    const first = reading.data;
    const extra = older && older.from === first ? older : null;
    const rows = first ? [...first.rows, ...(extra?.rows ?? [])] : null;
    const next = extra ? extra.next : (first?.next ?? null);

    const more = async () => {
        if (!first || !next || loadingMore) return;
        setLoadingMore(true);
        setMoreFailed(null);
        try {
            const page = await unwrap(() => actions.listSessionsAction({ cursor: next }), t("errors.loadFailed"));
            setOlder({ from: first, rows: [...(extra?.rows ?? []), ...page.rows], next: page.next });
        } catch (caught) {
            setMoreFailed(caught instanceof Error ? caught.message : t("errors.loadFailed"));
        } finally {
            setLoadingMore(false);
        }
    };

    return (
        <div className="flex w-full min-w-0 flex-col">
            <Link
                data-swipe-back
                href="/remote-desktops"
                className="mb-3 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4 shrink-0" aria-hidden />
                {t("actions.back")}
            </Link>
            <PageHeader title={t("activity.title")} description={t("activity.description")} />
            {rows === null && reading.error ? (
                <EmptyState title={reading.error} action={<Button onClick={reading.refresh}>{t("actions.retry")}</Button>} />
            ) : rows === null ? (
                <div className="flex flex-col gap-2">
                    {Array.from({ length: 6 }, (_, index) => (
                        <Skeleton key={index} className="h-9" />
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <EmptyState icon={<History className="size-5" aria-hidden />} title={t("activity.empty")} />
            ) : (
                <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[40rem] text-sm">
                        <thead className="text-start text-xs text-muted-foreground">
                            <tr className="border-b border-border">
                                <th className="px-3 py-2 font-medium">{t("activity.when")}</th>
                                <th className="px-3 py-2 font-medium">{t("activity.person")}</th>
                                <th className="px-3 py-2 font-medium">{t("activity.computer")}</th>
                                <th className="px-3 py-2 font-medium">{t("activity.result")}</th>
                                <th className="px-3 py-2 font-medium">{t("activity.duration")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const length = minutes(row);
                                return (
                                    <tr key={row.id} className="border-b border-border last:border-0">
                                        <td className="whitespace-nowrap px-3 py-2">
                                            <span title={new Date(row.requestedAt).toLocaleString()}>
                                                <hostUi.relativeTime.RelativeTime iso={row.requestedAt} />
                                            </span>
                                        </td>
                                        <td className="max-w-[12rem] truncate px-3 py-2" title={row.userName}>
                                            {row.userName}
                                        </td>
                                        <td className="max-w-[14rem] truncate px-3 py-2" title={row.computerName}>
                                            {row.removed ? t("activity.removed", { name: row.computerName }) : row.computerName}
                                            <span className="text-muted-foreground"> · {t(`protocol.${row.protocol}`)}</span>
                                        </td>
                                        <td className="max-w-[18rem] px-3 py-2">
                                            <span className="whitespace-nowrap">
                                                {t(`activity.outcome.${row.outcome}`)}
                                                {row.savedLogin ? <span className="text-muted-foreground"> · {t("activity.savedLogin")}</span> : null}
                                            </span>
                                            {row.reason ? (
                                                <span className="block truncate text-xs text-muted-foreground" title={t(`reason.${row.reason}`)}>
                                                    {t(`reason.${row.reason}`)}
                                                </span>
                                            ) : null}
                                            {row.pathName ? (
                                                <span className="block truncate text-xs text-muted-foreground" title={row.pathName}>
                                                    {t("card.via", { name: row.pathName })}
                                                </span>
                                            ) : null}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                                            {length === null ? "-" : t("activity.minutes", { count: length })}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            <ListEnd hasMore={next !== null} loading={loadingMore} failed={moreFailed} onMore={() => void more()} retryLabel={t("actions.retry")} />
        </div>
    );
}
