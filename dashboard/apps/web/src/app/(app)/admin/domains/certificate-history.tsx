"use client";

/** Every time a wildcard certificate was asked for, and where the ones that failed
 *  got stuck. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { certificateOrdersAction } from "./actions";
import { PageSection } from "@/components/page-section";
import { useDisplayFormat } from "@/components/display-format";
import * as paged from "@/components/paged-list/paged-table";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CertificateOrderView } from "@/lib/tls/certificate-orders";

const TONE = { running: "neutral", issued: "success", failed: "danger", cut: "warning" } as const;

export function CertificateHistory() {
    const t = useTranslations("admin");
    const format = useDisplayFormat();
    const [open, setOpen] = useState<CertificateOrderView | null>(null);
    const state = paged.usePagedTable<CertificateOrderView, "all">({
        cacheKey: "certificate-orders",
        filter: "all",
        load: (cursor, { query }, limit) =>
            certificateOrdersAction({ cursor, query, ...(limit ? { limit } : {}) })
    });
    const status = (order: CertificateOrderView) => (
        <ui.Badge variant={TONE[order.status]}>{t(`domains.certHistory.status.${order.status}`)}</ui.Badge>
    );
    return (
        <PageSection
            title={t("domains.certHistory.title")}
            description={t("domains.certHistory.description")}
        >
            <paged.PagedTableToolbar
                query={state.query}
                setQuery={state.setQuery}
                searchLabel={t("domains.certHistory.search")}
            />
            <paged.PagedTable
                state={state}
                columns={[
                    { label: t("domains.certHistory.certificate") },
                    { label: t("domains.certHistory.result") },
                    { label: t("domains.certHistory.when"), className: "hidden sm:table-cell" }
                ]}
                estimate={53}
                getKey={(order) => order.id}
                noMatch={t("domains.certHistory.noMatch")}
                empty={
                    <p className={ui.cn(ui.settingType.body, "rounded-lg border border-border px-3 py-8 text-center text-muted-foreground")}>
                        {t("domains.certHistory.empty")}
                    </p>
                }
                renderRow={(order, row) => (
                    <tr key={order.id} {...row} className="border-t border-border">
                        <td className="w-full max-w-0 px-3 py-2">
                            <button
                                type="button"
                                onClick={() => setOpen(order)}
                                className="block w-full min-w-0 text-start"
                            >
                                <span
                                    className="block truncate text-foreground hover:underline"
                                    title={`*.${order.domain}`}
                                >
                                    *.{order.domain}
                                </span>
                                <span className={ui.cn(ui.settingType.hint, "block truncate sm:hidden")}>
                                    {format.dateTime(order.startedAt)}
                                </span>
                                {order.detail ? (
                                    <span
                                        className={ui.cn(ui.settingType.hint, "block truncate")}
                                        title={order.detail}
                                    >
                                        {order.detail}
                                    </span>
                                ) : null}
                            </button>
                        </td>
                        <td className={ui.cn(paged.CELL, "whitespace-nowrap")}>{status(order)}</td>
                        <td
                            className={ui.cn(
                                paged.CELL,
                                ui.settingType.small,
                                "hidden whitespace-nowrap text-muted-foreground sm:table-cell"
                            )}
                        >
                            {format.dateTime(order.startedAt)}
                        </td>
                    </tr>
                )}
            />
            <ui.Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
                <ui.DialogContent
                    className="w-[min(36rem,95vw)] max-w-[min(36rem,95vw)]"
                    aria-describedby={undefined}
                >
                    {open ? (
                        <div className="flex min-w-0 flex-col gap-4">
                            <ui.DialogHeader>
                                <ui.DialogTitle className="break-words">*.{open.domain}</ui.DialogTitle>
                            </ui.DialogHeader>
                            <div className={ui.cn(ui.settingType.hint, "flex flex-wrap items-center gap-2")}>
                                {status(open)}
                                {open.expiresAt
                                    ? t("domains.certHistory.validUntil", { when: format.date(open.expiresAt) })
                                    : null}
                            </div>
                            <ol className={ui.cn(ui.settingType.body, "flex flex-col gap-2")}>
                                {open.steps.map((entry, index) => (
                                    <li key={index} className="flex min-w-0 flex-wrap justify-between gap-x-4">
                                        <span className="min-w-0 flex-[1_1_14rem] text-foreground [overflow-wrap:anywhere]">
                                            {t(`domains.certHistory.steps.${entry.step}`, { name: entry.name ?? "" })}
                                        </span>
                                        <span className={ui.cn(ui.settingType.hint, "tabular-nums")}>
                                            {format.dateTime(entry.at)}
                                        </span>
                                    </li>
                                ))}
                                {open.finishedAt ? (
                                    <li className="flex min-w-0 flex-wrap justify-between gap-x-4">
                                        <span className="min-w-0 flex-[1_1_14rem] text-foreground [overflow-wrap:anywhere]">
                                            {open.detail ?? t("domains.certHistory.done")}
                                        </span>
                                        <span className={ui.cn(ui.settingType.hint, "tabular-nums")}>
                                            {format.dateTime(open.finishedAt)}
                                        </span>
                                    </li>
                                ) : null}
                            </ol>
                            {open.status === "cut" ? (
                                <p className={ui.cn(ui.settingType.body, "text-muted-foreground")}>
                                    {t("domains.certHistory.cutHint")}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                </ui.DialogContent>
            </ui.Dialog>
        </PageSection>
    );
}
