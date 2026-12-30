"use client";

/** A page's services and the monitors inside each. */

import Link from "next/link";
import type { PageDetail } from "../lib/manage";
import { Button, EmptyState } from "@polaris/ui";
import { useStatusLocale, useStatusT } from "./i18n";
import { MonitorDot, monitorLine } from "./monitor-line";
import { ArrowDown, ArrowUp, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";

export function MonitorsSection({
    page,
    onAddMonitor,
    onAddService,
    onEditService,
    onDeleteService,
    onRemoveMonitor,
    onMoveService,
    onAddGroup,
    onEditGroup,
    onDeleteGroup,
    onMoveGroup
}: {
    page: PageDetail;
    onAddMonitor: (componentId: string) => void;
    onAddService: () => void;
    onEditService: (service: PageDetail["components"][number]) => void;
    onDeleteService: (service: { id: string; name: string }) => void;
    onRemoveMonitor: (componentId: string, checkId: string) => void;
    onMoveService: (id: string, direction: "up" | "down") => void;
    onAddGroup: () => void;
    onEditGroup: (group: PageDetail["groups"][number]) => void;
    onDeleteGroup: (group: PageDetail["groups"][number]) => void;
    onMoveGroup: (id: string, direction: "up" | "down") => void;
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
                    <Button variant="outline" size="sm" onClick={onAddGroup}>
                        {t("group.add")}
                    </Button>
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
                inPublicOrder(page).map((service) => (
                    <div key={service.id} className="rounded-lg border border-border bg-card">
                        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium" title={service.name}>
                                    {service.name}
                                </p>
                                {serviceMarks(service, page, t) ? (
                                    <p className="truncate text-[0.6875rem] text-muted-foreground">
                                        {serviceMarks(service, page, t)}
                                    </p>
                                ) : null}
                                {service.description ? (
                                    <p
                                        className="truncate text-xs text-muted-foreground"
                                        title={service.description}
                                    >
                                        {service.description}
                                    </p>
                                ) : null}
                            </div>
                            <MoveButtons onMove={(to) => onMoveService(service.id, to)} />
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
            {(page.groups ?? []).length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {(page.groups ?? []).map((group) => (
                        <li key={group.id} className="flex items-center gap-2 px-4 py-2">
                            <span
                                className="min-w-0 flex-1 truncate text-sm font-medium"
                                title={group.name}
                            >
                                {group.name}
                            </span>
                            <MoveButtons onMove={(to) => onMoveGroup(group.id, to)} />
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("group.edit")}
                                title={t("group.edit")}
                                onClick={() => onEditGroup(group)}
                            >
                                <Pencil aria-hidden />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("group.delete")}
                                title={t("group.delete")}
                                onClick={() => onDeleteGroup(group)}
                            >
                                <Trash2 aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}

function MoveButtons({ onMove }: { onMove: (direction: "up" | "down") => void }) {
    const t = useStatusT();
    return (
        <>
            {(["up", "down"] as const).map((direction) => (
                <Button
                    key={direction}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t(`component.move.${direction}`)}
                    title={t(`component.move.${direction}`)}
                    onClick={() => onMove(direction)}
                >
                    {direction === "up" ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />}
                </Button>
            ))}
        </>
    );
}

/** Components as the public page lists them: those in no group, then each group's. */
function inPublicOrder(page: PageDetail): PageDetail["components"] {
    return [null, ...(page.groups ?? []).map((group) => group.id)].flatMap((groupId) =>
        page.components.filter((component) => (component.groupId ?? null) === groupId)
    );
}

/** A service's group, manual status and visibility, in one line. */
function serviceMarks(
    service: PageDetail["components"][number],
    page: PageDetail,
    t: ReturnType<typeof useStatusT>
): string {
    return [
        page.groups?.find((group) => group.id === service.groupId)?.name,
        service.statusOverride ? t(`state.${service.statusOverride as "operational"}`) : undefined,
        service.hidden ? t("component.isHidden") : undefined
    ]
        .filter(Boolean)
        .join(" - ");
}
