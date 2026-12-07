"use client";

/**
 * The overview: what every account holds now, this month's money in and out,
 * where most of it went, and the latest movements. Each figure is per currency;
 * amounts in different currencies are never added together.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { ReadFailed } from "./parts";
import { PiggyBank } from "lucide-react";
import { MovementRow } from "./movement-row";
import type { OverviewView } from "../model/views";
import { readOverviewAction } from "../actions/books";
import { Button, EmptyState, Skeleton } from "@polaris/ui";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";

export function OverviewScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const money = useMoney();
    const router = useRouter();
    const read = useCallback(async () => (await unwrap(() => readOverviewAction(), t("errors.readFailed"))).overview, [t]);
    const overview = useFinanceRead<OverviewView>("overview", read);
    const data = overview.data;
    if (!data) {
        if (overview.error) return <ReadFailed message={overview.error} retry={overview.refresh} />;
        return (
            <div className="grid gap-3 sm:grid-cols-3" aria-busy="true">
                {[0, 1, 2].map((index) => (
                    <Skeleton key={index} className="h-24" />
                ))}
                <Skeleton className="h-64 sm:col-span-3" />
            </div>
        );
    }
    if (data.accounts === 0 && data.movements === 0) {
        return (
            <EmptyState
                icon={<PiggyBank className="size-6" />}
                title={data.mode === "business" ? t("overview.emptyBusinessTitle") : t("overview.emptyTitle")}
                description={t("overview.emptyBody")}
                action={manager ? <Button onClick={() => router.push("/finance/accounts")}>{t("accounts.new")}</Button> : undefined}
            />
        );
    }
    return (
        <div className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-3">
                <Card title={t("overview.balance")}>
                    {data.balances.length ? data.balances.map((row) => <Figure key={row.currency} text={money(row.cents, row.currency)} />) : <Figure text={money(0, "EUR")} />}
                </Card>
                <Card title={t("overview.monthIn")}>
                    {data.month.length ? data.month.map((row) => <Figure key={row.currency} text={money(row.incomeCents, row.currency)} tone="in" />) : <Figure text="-" />}
                </Card>
                <Card title={t("overview.monthOut")}>
                    {data.month.length ? data.month.map((row) => <Figure key={row.currency} text={money(row.expenseCents, row.currency)} tone="out" />) : <Figure text="-" />}
                </Card>
            </div>
            {data.topCategories.length ? (
                <Card title={t("overview.topCategories")}>
                    <ul className="flex flex-col gap-1.5">
                        {data.topCategories.map((row) => (
                            <li key={`${row.name}:${row.currency}`} className="flex min-w-0 items-center justify-between gap-3 text-sm">
                                <span className="min-w-0 truncate" title={row.name || t("movements.uncategorized")}>{row.name || t("movements.uncategorized")}</span>
                                <span className="shrink-0 font-mono tabular-nums">{money(row.cents, row.currency)}</span>
                            </li>
                        ))}
                    </ul>
                </Card>
            ) : null}
            <Card title={t("overview.recent")}>
                {data.recent.length ? (
                    <ul className="-mx-3 flex flex-col divide-y">
                        {data.recent.map((movement) => (
                            <MovementRow key={movement.id} movement={movement} />
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">{t("movements.emptyBody")}</p>
                )}
            </Card>
        </div>
    );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
            <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
            {children}
        </section>
    );
}

function Figure({ text, tone }: { text: string; tone?: "in" | "out" }) {
    return <p className={`truncate font-mono text-xl tabular-nums ${tone === "out" ? "text-destructive" : tone === "in" ? "text-emerald-600 dark:text-emerald-400" : ""}`} title={text}>{text}</p>;
}
