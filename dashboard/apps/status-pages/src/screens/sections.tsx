"use client";

/** A page's sections other than its monitors: overview, incidents, maintenance, settings. */

import { ConnectionsSection } from "./connections";
import { PageImportSection } from "./page-import";
import { LookSection } from "./look";
import { IntegrationsSection } from "./integrations";
import { MetricsSection } from "./metrics";
import Link from "next/link";
import type { PageDetail } from "../lib/manage";
import { SubscribersSection } from "./subscribers";
import { DomainSection } from "./domain-section";
import { Button, EmptyState } from "@polaris/ui";
import { useStatusLocale, useStatusT } from "./i18n";
import { Plus, Pencil, Share2, Trash2 } from "lucide-react";
import { MonitorDot, monitorLine, monitorState, type MonitorState } from "./monitor-line";

export function OverviewSection({
    page,
    onAddMonitor
}: {
    page: PageDetail;
    onAddMonitor: () => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    const monitors = page.components.flatMap((service) =>
        service.checks.map((check) => ({ check, service: service.name }))
    );
    if (monitors.length === 0) {
        return (
            <EmptyState
                title={t("overview.emptyTitle")}
                description={t("overview.emptyBody")}
                action={<Button onClick={onAddMonitor}>{t("monitor.add")}</Button>}
            />
        );
    }
    const count = (state: MonitorState) =>
        monitors.filter((one) => monitorState(one.check) === state).length;
    const down = monitors.filter((one) => monitorState(one.check) === "down");
    const open = page.incidents.filter((incident) => !incident.resolvedAt).length;
    const tiles = [
        { label: t("overview.up"), value: count("up") },
        { label: t("overview.down"), value: down.length },
        { label: t("overview.paused"), value: count("paused") },
        { label: t("overview.waiting"), value: count("waiting") },
        { label: t("nav.incidents"), value: open }
    ];
    return (
        <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {tiles.map((tile) => (
                    <div
                        key={tile.label}
                        className="min-w-0 rounded-lg border border-border bg-card p-3"
                    >
                        <dt className="truncate text-xs text-muted-foreground" title={tile.label}>
                            {tile.label}
                        </dt>
                        <dd className="text-lg font-semibold tabular-nums">{tile.value}</dd>
                    </div>
                ))}
            </dl>
            <div className="rounded-lg border border-border bg-card">
                <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                    {t("overview.downNow")}
                </p>
                {down.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-muted-foreground">
                        {t("overview.allUp")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border">
                        {down.map(({ check, service }) => (
                            <li key={check.id}>
                                <Link
                                    href={`/status-pages/${page.id}/monitors/${check.id}`}
                                    className="flex items-center gap-2 px-4 py-2 hover:bg-card-hover"
                                >
                                    <MonitorDot check={check} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-xs font-medium">
                                            {service}
                                        </span>
                                        <span className="block truncate text-[0.6875rem] text-muted-foreground">
                                            {monitorLine(check, t, locale)}
                                        </span>
                                    </span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

export function IncidentsSection({
    page,
    onAdd,
    onUpdate,
    onDelete,
    onEdit,
    onEditUpdate,
    onTemplate,
    onDeleteTemplate
}: {
    page: PageDetail;
    onAdd: () => void;
    onUpdate: (incident: { id: string; title: string; state: string }) => void;
    onDelete: (incident: { id: string; title: string }) => void;
    onEdit: (incident: PageDetail["incidents"][number]) => void;
    onEditUpdate: (update: { id: string; body: string }) => void;
    /** Null starts a new one. */
    onTemplate: (template: PageDetail["templates"][number] | null) => void;
    onDeleteTemplate: (template: { id: string; name: string }) => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    return (
        <section className="space-y-3" aria-labelledby="sp-incidents">
                <div className="flex items-center justify-between gap-2">
                    <h2 id="sp-incidents" className="text-sm font-semibold">
                        {t("incident.heading")}
                    </h2>
                    <Button variant="outline" size="sm" onClick={() => onAdd()}>
                        <Plus aria-hidden /> {t("incident.add")}
                    </Button>
                </div>
                {page.incidents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("incident.none")}</p>
                ) : (
                    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                        {page.incidents.map((incident) => (
                            <li key={incident.id} className="flex items-start gap-2 px-4 py-3">
                                <div className="min-w-0 flex-1">
                                    <p
                                        className="truncate text-sm font-medium"
                                        title={incident.title}
                                    >
                                        {incident.title}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {t(`impact.${incident.impact as "minor"}`)} -{" "}
                                        {t(`incidentState.${incident.state as "resolved"}`)} -{" "}
                                        {new Date(incident.startedAt).toLocaleString(locale, {
                                            dateStyle: "medium",
                                            timeStyle: "short"
                                        })}
                                    </p>
                                    <ul className="mt-1 space-y-1">
                                        {incident.updates.map((update) => (
                                            <li key={update.id} className="flex items-center gap-1">
                                                <span className="min-w-0 flex-1 truncate text-xs">
                                                    {update.body}
                                                </span>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("incident.editUpdate")}
                                                    title={t("incident.editUpdate")}
                                                    onClick={() => onEditUpdate(update)}
                                                >
                                                    <Pencil aria-hidden />
                                                </Button>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => onUpdate(incident)}
                                >
                                    {incident.state === "resolved"
                                        ? t("incident.reopen")
                                        : t("incident.postUpdate")}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("incident.editTitle")}
                                    title={t("incident.editTitle")}
                                    onClick={() => onEdit(incident)}
                                >
                                    <Pencil aria-hidden />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("incident.delete")}
                                    title={t("incident.delete")}
                                    onClick={() =>
                                        onDelete(incident)
                                    }
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
            <div className="flex items-center justify-between gap-2 pt-4">
                    <h3 className="text-sm font-semibold">{t("template.heading")}</h3>
                    <Button variant="outline" size="sm" onClick={() => onTemplate(null)}>
                        <Plus aria-hidden /> {t("template.add")}
                    </Button>
                </div>
                {(page.templates ?? []).length > 0 ? (
                    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                        {page.templates.map((template) => (
                            <li key={template.id} className="flex items-center gap-2 px-4 py-2">
                                <span
                                    className="min-w-0 flex-1 truncate text-sm"
                                    title={template.name}
                                >
                                    {template.name}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("template.editTitle")}
                                    title={t("template.editTitle")}
                                    onClick={() => onTemplate(template)}
                                >
                                    <Pencil aria-hidden />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("template.delete")}
                                    title={t("template.delete")}
                                    onClick={() => onDeleteTemplate(template)}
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

export function MaintenanceSection({
    page,
    onAdd,
    onDelete,
    onEdit,
    onNews
}: {
    page: PageDetail;
    onAdd: () => void;
    onDelete: (window: { id: string; title: string }) => void;
    onEdit: (window: PageDetail["maintenance"][number]) => void;
    onNews: (window: { id: string; title: string }) => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    return (
        <section className="space-y-3" aria-labelledby="sp-maintenance">
                <div className="flex items-center justify-between gap-2">
                    <h2 id="sp-maintenance" className="text-sm font-semibold">
                        {t("maintenance.heading")}
                    </h2>
                    <Button variant="outline" size="sm" onClick={() => onAdd()}>
                        <Plus aria-hidden /> {t("maintenance.add")}
                    </Button>
                </div>
                {page.maintenance.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("maintenance.none")}</p>
                ) : (
                    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                        {page.maintenance.map((window) => (
                            <li key={window.id} className="flex items-start gap-2 px-4 py-3">
                                <div className="min-w-0 flex-1">
                                    <p
                                        className="truncate text-sm font-medium"
                                        title={window.title}
                                    >
                                        {window.title}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {new Date(window.startsAt).toLocaleString(locale, {
                                            dateStyle: "medium",
                                            timeStyle: "short"
                                        })}{" "}
                                        -{" "}
                                        {new Date(window.endsAt).toLocaleString(locale, {
                                            dateStyle: "medium",
                                            timeStyle: "short"
                                        })}
                                    </p>
                                </div>
                                <Button variant="ghost" size="sm" onClick={() => onNews(window)}>
                                    {t("incident.postUpdate")}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("maintenance.editTitle")}
                                    title={t("maintenance.editTitle")}
                                    onClick={() => onEdit(window)}
                                >
                                    <Pencil aria-hidden />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("maintenance.delete")}
                                    title={t("maintenance.delete")}
                                    onClick={() =>
                                        onDelete(window)
                                    }
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                </section>
    );
}

export function SettingsSection({
    page,
    manager,
    onEdit,
    onShare,
    onDelete,
    onChanged
}: {
    page: PageDetail;
    manager: boolean;
    onEdit: () => void;
    onShare: () => void;
    onDelete: () => void;
    onChanged: () => void;
}) {
    const t = useStatusT();
    return (
        <div>
            <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={onEdit}>
                    <Pencil aria-hidden /> {t("page.edit")}
                </Button>
                {manager ? (
                    <Button variant="outline" onClick={onShare}>
                        <Share2 aria-hidden /> {t("page.share")}
                    </Button>
                ) : null}
            </div>
            <SubscribersSection page={page} onChanged={onChanged} />
            {manager ? <LookSection page={page} onChanged={onChanged} /> : null}
            <MetricsSection pageId={page.id} />
            {manager ? <IntegrationsSection pageId={page.id} /> : null}
            {manager ? <ConnectionsSection page={page} onChanged={onChanged} /> : null}
            <PageImportSection pageId={page.id} onChanged={onChanged} />
            {manager ? (
                <>
                    <DomainSection
                        pageId={page.id}
                        domain={page.customDomain}
                        published={page.published}
                        onChanged={onChanged}
                    />
                    <section className="mt-10 rounded-lg border border-danger/40 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-medium">{t("page.deleteTitle")}</p>
                                <p className="text-xs text-muted-foreground">
                                    {t("page.deleteBody")}
                                </p>
                            </div>
                            <Button variant="danger" onClick={onDelete}>
                                <Trash2 aria-hidden /> {t("page.delete")}
                            </Button>
                        </div>
                    </section>
                </>
            ) : null}
        </div>
    );
}
