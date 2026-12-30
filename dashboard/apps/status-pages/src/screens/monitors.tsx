"use client";

/** A page's services and the monitors inside each. */

import Link from "next/link";
import type { PageDetail } from "../lib/manage";
import { Button, EmptyState } from "@polaris/ui";
import { useStatusLocale, useStatusT } from "./i18n";
import { MonitorDot, monitorLine } from "./monitor-line";
import { ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";

export function MonitorsSection({
    page,
    onAddMonitor,
    onAddService,
    onEditService,
    onDeleteService,
    onRemoveMonitor
}: {
    page: PageDetail;
    onAddMonitor: (componentId: string) => void;
    onAddService: () => void;
    onEditService: (service: { id: string; name: string; description: string }) => void;
    onDeleteService: (service: { id: string; name: string }) => void;
    onRemoveMonitor: (componentId: string, checkId: string) => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    return (
        <section className="space-y-3" aria-labelledby="sp-monitors">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="sp-monitors" className="text-sm font-semibold">
                    {t("nav.monitors")}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" onClick={onAddService}>
                        {t("component.add")}
                    </Button>
                    <Button size="sm" onClick={() => onAddMonitor("")}>
                        <Plus aria-hidden /> {t("monitor.add")}
                    </Button>
                </div>
            </div>
            {page.components.length === 0 ? (
                <EmptyState
                    title={t("overview.emptyTitle")}
                    description={t("overview.emptyBody")}
                    action={<Button onClick={() => onAddMonitor("")}>{t("monitor.add")}</Button>}
                />
            ) : (
                page.components.map((service) => (
                    <div key={service.id} className="rounded-lg border border-border bg-card">
                        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium" title={service.name}>
                                    {service.name}
                                </p>
                                {service.description ? (
                                    <p
                                        className="truncate text-xs text-muted-foreground"
                                        title={service.description}
                                    >
                                        {service.description}
                                    </p>
                                ) : null}
                            </div>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("monitor.add")}
                                title={t("monitor.add")}
                                onClick={() => onAddMonitor(service.id)}
                            >
                                <Plus aria-hidden />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("component.edit")}
                                title={t("component.edit")}
                                onClick={() => onEditService(service)}
                            >
                                <Pencil aria-hidden />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("component.delete")}
                                title={t("component.delete")}
                                onClick={() => onDeleteService(service)}
                            >
                                <Trash2 aria-hidden />
                            </Button>
                        </div>
                        {service.checks.length === 0 ? (
                            <p className="px-4 py-3 text-xs text-muted-foreground">
                                {t("check.none")}
                            </p>
                        ) : (
                            <ul className="divide-y divide-border">
                                {service.checks.map((row) => {
                                    const what = `${t(`check.kinds.${row.kind as "http"}`)}${
                                        row.target ? ` - ${row.target}` : ""
                                    }${row.port ? `:${row.port}` : ""}`;
                                    return (
                                        <li key={row.id} className="flex items-center gap-1 pe-2">
                                            <Link
                                                href={`/watch/monitors/${row.id}`}
                                                className="flex min-w-0 flex-1 items-center gap-2 px-4 py-2 hover:bg-card-hover"
                                            >
                                                <MonitorDot check={row} />
                                                <span className="min-w-0 flex-1">
                                                    <span
                                                        className="block truncate text-xs font-medium"
                                                        title={what}
                                                    >
                                                        {what}
                                                    </span>
                                                    <span className="block truncate text-[0.6875rem] text-muted-foreground">
                                                        {monitorLine(row, t, locale)}
                                                    </span>
                                                </span>
                                                <ChevronRight
                                                    className="size-4 shrink-0 text-muted-foreground"
                                                    aria-hidden
                                                />
                                            </Link>
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("monitor.remove")}
                                                title={t("monitor.remove")}
                                                onClick={() => onRemoveMonitor(service.id, row.id)}
                                            >
                                                <X aria-hidden />
                                            </Button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                ))
            )}
        </section>
    );
}
