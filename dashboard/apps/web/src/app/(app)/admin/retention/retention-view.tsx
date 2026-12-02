"use client";

/**
 * The three periods, with what is actually in each table beside them.
 *
 * A period on its own is a number nobody can judge. "30 days" means something
 * once it sits next to "412,000 notifications, 380,000 of them older than that",
 * and that second line is the whole reason this screen is worth opening: it says
 * what the setting is about to do before it is saved.
 *
 * The counts are read after the first paint (a whole-table count is a scan on a
 * large instance) and kept for the next visit, so they describe the period that
 * is saved rather than the one being considered. Said as much, rather than
 * recomputed as the selector moves: a number that changed as somebody scrolled a
 * menu would look like rows disappearing while they decided.
 */

import { useState } from "react";
import { runAction } from "@/lib/run-action";
import { grouped } from "@/app/(app)/network/firewall/grouped";
import { Loader2, Trash2 } from "lucide-react";
import { Button, Card, CardBody, cn, Select, settingType, Skeleton } from "@polaris/ui";
import { useLiveResource } from "@/components/use-live-resource";
import { saveRetentionAction, sweepRetentionAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    RETENTION_DAYS,
    RETENTION_SUBJECTS,
    type RetentionDays,
    type RetentionPolicy,
    type RetentionSubject
} from "@polaris/core";

export type RetentionTotals = Record<RetentionSubject, { total: number; due: number }>;

export const RETENTION_TOTALS_URL = "/api/admin/retention/totals";

export function RetentionView({ policy }: { policy: RetentionPolicy }) {
    const t = useTranslations("admin");
    const live = useLiveResource<RetentionTotals>({
        url: RETENTION_TOTALS_URL,
        cacheKey: "admin.retention.totals",
        intervalMs: 0,
        select: (body) => body as RetentionTotals
    });
    const totals = live.data;
    const tc = useTranslations("common");
    const [draft, setDraft] = useState<RetentionPolicy>(policy);
    const [busy, setBusy] = useState(false);
    const [sweeping, setSweeping] = useState(false);
    const [error, setError] = useState("");
    const [note, setNote] = useState("");

    const changed = RETENTION_SUBJECTS.some((subject) => draft[subject] !== policy[subject]);

    const save = async () => {
        setBusy(true);
        setError("");
        setNote("");
        const result = await runAction(() => saveRetentionAction(draft), setError);
        setBusy(false);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        setNote(t("retention.saved"));
        // What is due depends on the period just saved.
        live.refresh();
    };

    const sweepNow = async () => {
        setSweeping(true);
        setError("");
        setNote("");
        const result = await runAction(() => sweepRetentionAction(), setError);
        setSweeping(false);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        live.refresh();
        const removed = result.removed ?? 0;
        setNote(
            removed === 0
                ? t("retention.sweep.nothingDue")
                : result.more
                  ? t("retention.sweep.removedMore", { count: removed, removed: grouped(removed) })
                  : t("retention.sweep.removed", { count: removed, removed: grouped(removed) })
        );
    };

    const unread = live.error ?? live.stale;

    return (
        <div className="flex flex-col gap-4">
            {unread !== null ? (
                <div className="flex flex-wrap items-center gap-3">
                    <p role="alert" className={settingType.error}>
                        {t(
                            live.error !== null
                                ? "retention.counts.loadFailed"
                                : "retention.counts.stale"
                        )}
                    </p>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={live.refreshing}
                        onClick={live.refresh}
                    >
                        {live.refreshing ? <Loader2 className="size-4 animate-spin" /> : null}
                        {t("retention.counts.retry")}
                    </Button>
                </div>
            ) : null}
            {RETENTION_SUBJECTS.map((subject) => {
                const counts = totals?.[subject] ?? null;
                const keeping = policy[subject];
                const label = t(`retention.subjects.${subject}.label`);
                const record = counts && { count: counts.total, total: grouped(counts.total) };
                return (
                    <Card key={subject}>
                        <CardBody className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                    <h2 className="text-sm font-medium">{label}</h2>
                                    <p className={settingType.hint}>
                                        {t(`retention.subjects.${subject}.note`)}
                                    </p>
                                </div>
                                <Select
                                    aria-label={t("retention.howLong", { subject: label })}
                                    className="w-40 shrink-0"
                                    value={String(draft[subject])}
                                    onValueChange={(next) =>
                                        setDraft({
                                            ...draft,
                                            [subject]: Number(next) as RetentionDays
                                        })
                                    }
                                    options={RETENTION_DAYS.map((days) => ({
                                        value: String(days),
                                        label: t(`retention.periods.d${days}`)
                                    }))}
                                />
                            </div>

                            {/* What is in there now, against what is saved rather
                                than against what is on the selector - so the
                                number does not change while somebody is deciding. */}
                            {live.error !== null ? null : !counts || !record ? (
                                <div className="border-t border-border pt-3">
                                    <Skeleton className="h-4 w-64 max-w-full" />
                                </div>
                            ) : (
                                <p className={cn(settingType.small, "text-muted-foreground border-t border-border pt-3")}>
                                    {keeping === 0
                                        ? t("retention.counts.forever", record)
                                        : counts.due === 0
                                          ? t("retention.counts.noneDue", {
                                                ...record,
                                                period: t(`retention.periodsInline.d${keeping}`)
                                            })
                                          : t("retention.counts.due", {
                                                ...record,
                                                due: grouped(counts.due),
                                                period: t(`retention.periodsInline.d${keeping}`)
                                            })}
                                </p>
                            )}
                        </CardBody>
                    </Card>
                );
            })}

            {error ? <p className={settingType.error}>{error}</p> : null}
            {note ? <p className={cn(settingType.body, "text-muted-foreground")}>{note}</p> : null}

            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={busy || !changed} onClick={() => void save()}>
                    {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                    {tc("actions.save")}
                </Button>
                {/* For the operator who has just shortened a period and wants to
                    watch the number move, rather than wait an hour to find out
                    whether it worked. */}
                <Button
                    size="sm"
                    variant="outline"
                    disabled={sweeping || changed}
                    title={changed ? t("retention.sweep.saveFirst") : undefined}
                    onClick={() => void sweepNow()}
                >
                    {sweeping ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <Trash2 className="size-4" />
                    )}
                    {t("retention.sweep.run")}
                </Button>
                <p className={settingType.hint}>{t("retention.sweep.hint")}</p>
            </div>
        </div>
    );
}
