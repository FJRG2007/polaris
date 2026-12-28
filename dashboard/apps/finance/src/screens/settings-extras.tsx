"use client";

/**
 * Settings, continued: the calendar feed's address (made here, shown once,
 * replaced or turned off from here) and the change history of the books,
 * newest first, fifty lines at a time.
 */

import { useCallback, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { ReadFailed, RowsSkeleton } from "./parts";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Button, CopyButton, Input, useToast } from "@polaris/ui";
import type { CalendarFeedView, HistoryView } from "../model/views";
import { makeCalendarFeedAction, readCalendarFeedAction, readHistoryAction, removeCalendarFeedAction } from "../actions/extras";

export function CalendarFeedSection() {
    const t = useFinanceT();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const appUrl = hostUi.appUrl.useAppUrl();
    const read = useCallback(async () => (await unwrap(() => readCalendarFeedAction(), t("errors.readFailed"))).feed, [t]);
    const feed = useFinanceRead<CalendarFeedView>("calendar-feed", read);
    const [address, setAddress] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const make = async () => {
        if (feed.data?.active) {
            const ok = await confirm({ title: t("calendar.replaceTitle"), description: t("calendar.replaceBody"), confirmLabel: t("calendar.replace"), danger: true });
            if (!ok) return;
        }
        setBusy(true);
        try {
            const made = await unwrap(() => makeCalendarFeedAction(), t("errors.saveFailed"));
            setAddress(`${appUrl}${made.path}`);
            feed.refresh();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const stop = async () => {
        await confirm({ title: t("calendar.stopTitle"), description: t("calendar.stopBody"), confirmLabel: t("calendar.stop"), pendingLabel: t("calendar.stop"), danger: true, run: stopNow });
    };
    const stopNow = async () => {
        try {
            await unwrap(() => removeCalendarFeedAction(), t("errors.saveFailed"));
            setAddress(null);
            feed.refresh();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    return (
        <section className="flex flex-col gap-3">
            {confirmNode}
            <h2 className="text-sm font-semibold">{t("calendar.title")}</h2>
            <p className="text-sm text-muted-foreground">{t("calendar.hint")}</p>
            {feed.data === null ? (
                feed.error ? <ReadFailed message={feed.error} retry={feed.refresh} /> : <RowsSkeleton rows={1} />
            ) : (
                <>
                    {address ? (
                        <div className="flex min-w-0 flex-col gap-1">
                            <div className="flex min-w-0 items-center gap-2">
                                <Input readOnly value={address} className="min-w-0 flex-1 font-mono text-xs" aria-label={t("calendar.address")} onFocus={(event) => event.target.select()} />
                                <CopyButton value={address} label={t("calendar.copy")} className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-muted" />
                            </div>
                            <p className="text-xs text-muted-foreground">{t("calendar.shownOnce")}</p>
                        </div>
                    ) : feed.data.active ? (
                        <p className="text-sm">{t("calendar.active", { date: feed.data.createdAt ? format.dateTime(feed.data.createdAt) : "" })}</p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                        <Button variant="outline" onClick={() => void make()} aria-disabled={busy}>
                            {feed.data.active ? t("calendar.replace") : t("calendar.make")}
                        </Button>
                        {feed.data.active ? (
                            <Button variant="ghost" onClick={() => void stop()}>
                                {t("calendar.stop")}
                            </Button>
                        ) : null}
                    </div>
                </>
            )}
        </section>
    );
}

export function HistorySection() {
    const t = useFinanceT();
    const format = hostUi.displayFormat.useDisplayFormat();
    const read = useCallback(async () => (await unwrap(() => readHistoryAction({}), t("errors.readFailed"))).history, [t]);
    const history = useFinanceRead<HistoryView>("history", read);
    const [more, setMore] = useState<HistoryView["rows"]>([]);
    const [next, setNext] = useState<HistoryView["next"] | undefined>(undefined);
    const [loading, setLoading] = useState(false);
    const cursor = next === undefined ? (history.data?.next ?? null) : next;
    const rows = [...(history.data?.rows ?? []), ...more];

    const loadMore = async () => {
        if (!cursor) return;
        setLoading(true);
        try {
            const page = (await unwrap(() => readHistoryAction({ before: cursor }), t("errors.readFailed"))).history;
            setMore([...more, ...page.rows]);
            setNext(page.next);
        } finally {
            setLoading(false);
        }
    };

    return (
        <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold">{t("history.title")}</h2>
            {history.data === null ? (
                history.error ? <ReadFailed message={history.error} retry={history.refresh} /> : <RowsSkeleton rows={3} />
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("history.empty")}</p>
            ) : (
                <>
                    <ul className="flex flex-col divide-y rounded-lg border text-sm">
                        {rows.map((row) => {
                            const what = t("history.line", { action: row.action, entity: row.entity, name: row.summary || "-" });
                            return (
                                <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                                    <span className="min-w-0 flex-1 truncate" title={what}>{what}</span>
                                    <span className="shrink-0 text-xs text-muted-foreground">{[row.actorName, format.dateTime(row.at)].filter(Boolean).join(" - ")}</span>
                                </li>
                            );
                        })}
                    </ul>
                    {cursor ? (
                        <Button variant="ghost" className="self-start" onClick={() => void loadMore()} aria-disabled={loading}>
                            {t("movements.loadMore")}
                        </Button>
                    ) : null}
                </>
            )}
        </section>
    );
}
