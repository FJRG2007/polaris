"use client";

/**
 * The operator's screens: a sidebar with every page and the open page's
 * sections, and beside it the section at `/status-pages/<id>/<section>`.
 *
 * The header and the frame draw at once; only the region waiting on data shows
 * a skeleton, and what the last visit read is drawn first from this tab's
 * cache while the server is asked again.
 */

import Link from "next/link";
import "../lib/share-subjects";
import { useRouter } from "next/navigation";
import { hostUi } from "@polaris/app-host/client";
import { ExternalLink, Eye, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
    Button,
    ConfirmDeleteDialog,
    CopyButton,
    EmptyState,
    PageHeader,
    Skeleton,
    useToast,
    createDepartures,
    pollWhileVisible
} from "@polaris/ui";
import { StatusView } from "./status-view";
import { MonitorsSection } from "./monitors";
import { Sidebar } from "./sidebar";
import type { Section } from "../model/sections";
import { MonitorPicker } from "./monitor-picker";
import {
    IncidentsSection,
    MaintenanceSection,
    OverviewSection,
    SettingsSection
} from "./sections";
import { readCache, unwrap, useStatusLocale, useStatusT, writeCache } from "./i18n";
import {
    ComponentDialog,
    GroupDialog,
    type ComponentFormValues,
    PageDialog,
    UpdateDialog
} from "./forms";
import {
    IncidentDialog,
    MaintenanceDialog,
    NoteDialog,
    TemplateDialog,
    type Note
} from "./incident-forms";
import {
    detachMonitorAction,
    deleteComponentAction,
    deleteGroupAction,
    deleteTemplateAction,
    editIncidentUpdateAction,
    postMaintenanceUpdateAction,
    moveComponentAction,
    moveGroupAction,
    deleteIncidentAction,
    deleteMaintenanceAction,
    deletePageAction,
    listPagesAction,
    pageDetailAction,
    previewAction
} from "../actions/manage";
import type { PublicStatusPage } from "../lib/public";
import type { PageDetail, PageSummary } from "../lib/manage";

const PUBLIC_BASE = "/status";

const NEW_PAGE = {
    id: null,
    title: "",
    slug: "",
    description: "",
    published: false,
    subscribersEnabled: true,
    historyDays: 90,
    autoIncidents: false,
    remindHours: 24
};

const NEW_COMPONENT: ComponentFormValues = {
    id: null,
    name: "",
    description: "",
    groupId: null,
    statusOverride: null,
    link: "",
    tags: [],
    hidden: false
};

/** How often an open page's monitors are read again. */
const REFRESH_MS = 30_000;

const { ShareDialog } = hostUi.accessShareDialog;

/** Pages deleted from their own screen, left out of the list while the server answers. */
const pageDepartures = createDepartures();

/**
 * `manager` is whoever holds `status.manage`; anybody else here was given
 * single pages to edit, and is offered nothing that makes, deletes or shares a
 * page or touches its domain.
 */
export function StatusPagesScreen({
    pageId,
    section,
    manager
}: {
    pageId: string | null;
    section: Section;
    manager: boolean;
}) {
    const t = useStatusT();
    const router = useRouter();
    const [pages, setPages] = useState<PageSummary[] | null>(() => readCache("pages"));
    const [failed, setFailed] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);

    const load = useCallback(() => {
        unwrap(() => listPagesAction(), t("errors.generic"))
            .then((answer) => {
                setPages(answer.pages);
                setFailed(null);
                writeCache("pages", answer.pages);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [t]);
    useEffect(load, [load]);

    const leaving = pageDepartures.useLeaving();
    const listed = pages?.filter((page) => !leaving.has(page.id)) ?? null;

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
            <Sidebar
                pages={listed}
                pageId={pageId}
                section={section}
                manager={manager}
                onCreate={() => setCreating(true)}
            />
            <div className="min-w-0 flex-1">
                {pageId ? (
                    <PageEditor
                        key={pageId}
                        pageId={pageId}
                        section={section}
                        manager={manager}
                        onPageChanged={load}
                    />
                ) : (
                    <>
                        <PageHeader
                            title={t("list.title")}
                            description={t("list.description")}
                            actions={
                                manager ? (
                                    <Button onClick={() => setCreating(true)}>
                                        <Plus aria-hidden /> {t("list.new")}
                                    </Button>
                                ) : undefined
                            }
                        />
                        <PageCards pages={listed} failed={failed} manager={manager} retry={load} />
                    </>
                )}
            </div>
            <PageDialog
                open={creating}
                onOpenChange={setCreating}
                initial={NEW_PAGE}
                onSaved={(id) => {
                    load();
                    router.push(`/status-pages/${id}`);
                }}
            />
        </div>
    );
}

function PageCards({
    pages,
    failed,
    manager,
    retry
}: {
    pages: readonly PageSummary[] | null;
    failed: string | null;
    manager: boolean;
    retry: () => void;
}) {
    const t = useStatusT();
    if (failed && !pages) {
        return (
            <EmptyState
                title={t("errors.loadFailed")}
                description={failed}
                action={
                    <Button variant="outline" onClick={retry}>
                        {t("actions.retry")}
                    </Button>
                }
            />
        );
    }
    if (pages === null) {
        return (
            <div className="space-y-2" aria-busy>
                {[0, 1, 2].map((row) => (
                    <Skeleton key={row} className="h-14 w-full" />
                ))}
            </div>
        );
    }
    if (pages.length === 0) {
        return <EmptyState title={t("list.emptyTitle")} description={t("list.emptyBody")} />;
    }
    return (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {pages.map((page) => (
                <li key={page.id}>
                    <Link
                        href={`/status-pages/${page.id}`}
                        className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-card-hover"
                    >
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium" title={page.title}>
                                {page.title}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                                {PUBLIC_BASE}/{page.slug} -{" "}
                                {t("list.components", { count: page.components.toString() })}
                            </span>
                        </span>
                        {manager ? null : <SharedBadge />}
                        {page.openIncidents > 0 ? (
                            <span className="shrink-0 rounded-full bg-danger/15 px-2 py-0.5 text-xs text-danger">
                                {t("list.openIncidents", { count: page.openIncidents.toString() })}
                            </span>
                        ) : null}
                        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                            {page.published ? t("page.isPublished") : t("page.isDraft")}
                        </span>
                    </Link>
                </li>
            ))}
        </ul>
    );
}

/** The marker on a page somebody shared with this reader. */
function SharedBadge() {
    const t = useStatusT();
    return (
        <span
            className="min-w-0 max-w-full shrink-0 truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
            title={t("list.sharedWithYou")}
        >
            {t("list.sharedWithYou")}
        </span>
    );
}

type Pending =
    | { kind: "page" }
    | { kind: "component" | "group" | "incident" | "maintenance" | "template"; id: string; name: string };

function PageEditor({
    pageId,
    section,
    manager,
    onPageChanged
}: {
    pageId: string;
    section: Section;
    manager: boolean;
    onPageChanged: () => void;
}) {
    const appUrl = hostUi.appUrl.useAppUrl();
    const t = useStatusT();
    const locale = useStatusLocale();
    const toast = useToast();
    const router = useRouter();
    const [page, setPage] = useState<PageDetail | null>(() => readCache(`page:${pageId}`));
    const [failed, setFailed] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [sharing, setSharing] = useState(false);
    const [component, setComponent] = useState<ComponentFormValues | null>(null);
    const [group, setGroup] = useState<{
        id: string | null;
        name: string;
        collapse: string;
    } | null>(null);
    /** The service the monitor picker was opened from; null while closed. */
    const [picking, setPicking] = useState<string | null>(null);
    const [incidentOpen, setIncidentOpen] = useState(false);
    const [updating, setUpdating] = useState<{ id: string; title: string; state: string } | null>(
        null
    );
    const [maintenanceOpen, setMaintenanceOpen] = useState(false);
    const [editedWindow, setEditedWindow] = useState<PageDetail["maintenance"][number] | null>(
        null
    );
    const [editedIncident, setEditedIncident] = useState<PageDetail["incidents"][number] | null>(
        null
    );
    const [note, setNote] = useState<(Note & { kind: "update" | "window" }) | null>(null);
    const [template, setTemplate] = useState<Parameters<typeof TemplateDialog>[0]["template"] | null>(
        null
    );
    const [deleting, setDeleting] = useState<Pending | null>(null);
    const [deletePending, setDeletePending] = useState(false);
    const [preview, setPreview] = useState<PublicStatusPage | null>(null);
    const [showPreview, setShowPreview] = useState(false);

    const load = useCallback(() => {
        unwrap(() => pageDetailAction({ id: pageId }), t("errors.generic"))
            .then((answer) => {
                setPage(answer.page);
                setFailed(null);
                writeCache(`page:${pageId}`, answer.page);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [pageId, t]);
    useEffect(() => {
        load();
        return pollWhileVisible(load, REFRESH_MS);
    }, [load]);
    const changed = useCallback(() => {
        load();
        onPageChanged();
    }, [load, onPageChanged]);

    useEffect(() => {
        if (!showPreview || !page) return;
        let live = true;
        unwrap(() => previewAction({ slug: page.slug }), t("errors.generic"))
            .then((answer) => live && setPreview(answer.view))
            .catch(() => live && setPreview(null));
        return () => {
            live = false;
        };
    }, [showPreview, page, t]);

    const services = useMemo(
        () => (page?.components ?? []).map((entry) => ({ id: entry.id, name: entry.name })),
        [page]
    );
    const pageInitial = useMemo(
        () =>
            page
                ? {
                      id: page.id,
                      title: page.title,
                      slug: page.slug,
                      description: page.description,
                      published: page.published,
                      subscribersEnabled: page.subscribersEnabled,
                      historyDays: page.historyDays ?? 90,
                      autoIncidents: page.autoIncidents ?? false,
                      remindHours: page.remindHours ?? 24
                  }
                : NEW_PAGE,
        [page]
    );
    /** Takes the row off the screen first and puts it back if the server refuses. */
    const confirmDelete = async () => {
        if (!deleting || !page) return;
        const before = page;
        setDeletePending(true);
        try {
            if (deleting.kind === "page") {
                // Back to the list at once, which leaves the page out meanwhile.
                const { id, title } = page;
                void pageDepartures
                    .leave(id, () =>
                        unwrap(() => deletePageAction({ id }), t("errors.generic")).catch(
                            (caught: Error) => ({ error: caught.message })
                        )
                    )
                    .then((refused) => {
                        if (refused !== null) {
                            toast.show({
                                title: t("errors.pageNotDeleted", { title }),
                                body: refused
                            });
                        }
                    });
                setDeleting(null);
                router.push("/status-pages");
                return;
            }
            const id = deleting.id;
            const optimistic: PageDetail = {
                ...page,
                groups: (page.groups ?? []).filter((row) => row.id !== id),
                templates: (page.templates ?? []).filter((row) => row.id !== id),
                components: page.components
                    .filter((entry) => !(deleting.kind === "component" && entry.id === id))
                    .map((entry) => (entry.groupId === id ? { ...entry, groupId: null } : entry)),
                incidents: page.incidents.filter((row) => row.id !== id),
                maintenance: page.maintenance.filter((row) => row.id !== id)
            };
            setPage(optimistic);
            setDeleting(null);
            const action = {
                component: deleteComponentAction,
                group: deleteGroupAction,
                template: deleteTemplateAction,
                incident: deleteIncidentAction,
                maintenance: deleteMaintenanceAction
            }[deleting.kind];
            await unwrap(() => action({ id }), t("errors.generic"));
            writeCache(`page:${pageId}`, optimistic);
            onPageChanged();
        } catch (caught) {
            setPage(before);
            toast.show({ title: t("errors.deleteFailed"), body: (caught as Error).message });
        } finally {
            setDeletePending(false);
        }
    };

    const header = (
        <div className="mb-4 space-y-3">
            <PageHeader
                title={page?.title ?? t("page.loading")}
                description={page ? `${PUBLIC_BASE}/${page.slug}` : undefined}
                actions={
                    page ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {manager ? null : <SharedBadge />}
                            <CopyButton value={`${appUrl}${PUBLIC_BASE}/${page.slug}`} />
                            {page.published ? (
                                <Button variant="outline" asChild>
                                    <a
                                        href={`${PUBLIC_BASE}/${page.slug}`}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        <ExternalLink aria-hidden /> {t("page.open")}
                                    </a>
                                </Button>
                            ) : null}
                            <Button
                                variant="outline"
                                onClick={() => setShowPreview((on) => !on)}
                                aria-pressed={showPreview}
                            >
                                <Eye aria-hidden />{" "}
                                {showPreview ? t("page.hidePreview") : t("page.preview")}
                            </Button>
                        </div>
                    ) : null
                }
            />
            {page && !page.published ? (
                <p className="rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
                    {t("page.draftNotice")}
                </p>
            ) : null}
        </div>
    );

    if (!page) {
        return (
            <>
                {header}
                {failed ? (
                    <EmptyState
                        title={t("errors.loadFailed")}
                        description={failed}
                        action={
                            <Button variant="outline" onClick={load}>
                                {t("actions.retry")}
                            </Button>
                        }
                    />
                ) : (
                    <div className="space-y-2" aria-busy>
                        {[0, 1, 2].map((row) => (
                            <Skeleton key={row} className="h-20 w-full" />
                        ))}
                    </div>
                )}
            </>
        );
    }

    const addMonitor = (componentId: string) => setPicking(componentId);
    /** Off the screen first; the reload puts it back if the server refuses. */
    const removeMonitor = (componentId: string, checkId: string) => {
        setPage({
            ...page,
            components: page.components.map((entry) =>
                entry.id === componentId
                    ? { ...entry, checks: entry.checks.filter((row) => row.id !== checkId) }
                    : entry
            )
        });
        unwrap(() => detachMonitorAction({ componentId, checkId }), t("errors.generic"))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(changed);
    };

    const move = (action: typeof moveComponentAction, id: string, direction: "up" | "down") => {
        unwrap(() => action({ id, direction }), t("errors.generic"))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(changed);
    };

    return (
        <>
            {header}

            {showPreview ? (
                <div className="mb-6 rounded-lg border border-border">
                    {preview ? (
                        <StatusView view={preview} t={t} locale={locale} />
                    ) : (
                        <Skeleton className="h-64 w-full" />
                    )}
                </div>
            ) : null}

            {section === "overview" ? (
                <OverviewSection page={page} onAddMonitor={() => addMonitor("")} />
            ) : null}
            {section === "monitors" ? (
                <MonitorsSection
                    page={page}
                    onAddMonitor={addMonitor}
                    onAddService={() => setComponent(NEW_COMPONENT)}
                    onEditService={(service) => setComponent(service)}
                    onMoveService={(id, direction) => move(moveComponentAction, id, direction)}
                    onAddGroup={() => setGroup({ id: null, name: "", collapse: "expanded" })}
                    onEditGroup={setGroup}
                    onDeleteGroup={(row) =>
                        setDeleting({ kind: "group", id: row.id, name: row.name })
                    }
                    onMoveGroup={(id, direction) => move(moveGroupAction, id, direction)}
                    onDeleteService={(service) =>
                        setDeleting({ kind: "component", id: service.id, name: service.name })
                    }
                    onRemoveMonitor={removeMonitor}
                />
            ) : null}
            {section === "incidents" ? (
                <IncidentsSection
                    page={page}
                    onAdd={() => {
                        setEditedIncident(null);
                        setIncidentOpen(true);
                    }}
                    onEdit={(incident) => {
                        setEditedIncident(incident);
                        setIncidentOpen(true);
                    }}
                    onEditUpdate={(update) =>
                        setNote({
                            kind: "update",
                            id: update.id,
                            body: update.body,
                            title: t("incident.editUpdate"),
                            announce: false
                        })
                    }
                    onTemplate={(row) =>
                        setTemplate(
                            row ?? { id: null, name: "", title: "", body: "", impact: "minor" }
                        )
                    }
                    onDeleteTemplate={(row) =>
                        setDeleting({ kind: "template", id: row.id, name: row.name })
                    }
                    onUpdate={setUpdating}
                    onDelete={(incident) =>
                        setDeleting({ kind: "incident", id: incident.id, name: incident.title })
                    }
                />
            ) : null}
            {section === "maintenance" ? (
                <MaintenanceSection
                    page={page}
                    onAdd={() => {
                        setEditedWindow(null);
                        setMaintenanceOpen(true);
                    }}
                    onEdit={(row) => {
                        setEditedWindow(row);
                        setMaintenanceOpen(true);
                    }}
                    onNews={(row) =>
                        setNote({
                            kind: "window",
                            id: row.id,
                            body: "",
                            title: t("incident.updateTitle", { title: row.title }),
                            announce: true
                        })
                    }
                    onDelete={(window) =>
                        setDeleting({ kind: "maintenance", id: window.id, name: window.title })
                    }
                />
            ) : null}
            {section === "settings" ? (
                <SettingsSection
                    page={page}
                    manager={manager}
                    onEdit={() => setEditing(true)}
                    onShare={() => setSharing(true)}
                    onDelete={() => setDeleting({ kind: "page" })}
                    onChanged={changed}
                />
            ) : null}

            {manager ? (
                <ShareDialog
                    open={sharing}
                    onOpenChange={setSharing}
                    subject="status.page"
                    subjectId={page.id}
                    name={page.title}
                />
            ) : null}
            <PageDialog
                open={editing}
                onOpenChange={setEditing}
                initial={pageInitial}
                onSaved={changed}
            />
            {component ? (
                <ComponentDialog
                    open
                    onOpenChange={(open) => !open && setComponent(null)}
                    pageId={page.id}
                    initial={component}
                    groups={page.groups ?? []}
                    onSaved={changed}
                />
            ) : null}
            {group ? (
                <GroupDialog
                    open
                    onOpenChange={(open) => !open && setGroup(null)}
                    pageId={page.id}
                    initial={group}
                    onSaved={changed}
                />
            ) : null}
            {picking !== null ? (
                <MonitorPicker
                    pageId={page.id}
                    services={services}
                    componentId={picking}
                    onClose={() => setPicking(null)}
                    onSaved={changed}
                />
            ) : null}
            <IncidentDialog
                open={incidentOpen}
                onOpenChange={setIncidentOpen}
                pageId={page.id}
                components={services}
                templates={page.templates ?? []}
                incident={editedIncident}
                onSaved={changed}
            />
            {note ? (
                <NoteDialog
                    note={note}
                    onClose={() => setNote(null)}
                    send={
                        note.kind === "update"
                            ? editIncidentUpdateAction
                            : postMaintenanceUpdateAction
                    }
                    onSaved={changed}
                />
            ) : null}
            {template ? (
                <TemplateDialog
                    pageId={page.id}
                    template={template}
                    onClose={() => setTemplate(null)}
                    onSaved={changed}
                />
            ) : null}
            <UpdateDialog
                open={updating !== null}
                onOpenChange={(open) => !open && setUpdating(null)}
                incident={updating}
                onSaved={changed}
            />
            <MaintenanceDialog
                open={maintenanceOpen}
                onOpenChange={setMaintenanceOpen}
                pageId={page.id}
                components={services}
                window={editedWindow}
                onSaved={load}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={
                    deleting?.kind === "page" ? page.title : deleting ? deleting.name : ""
                }
                requireTyping={deleting?.kind === "page"}
                kind={t(`deleteKind.${deleting?.kind ?? "page"}`)}
                description={deleting?.kind === "page" ? t("page.deleteBody") : undefined}
                pending={deletePending}
                onConfirm={() => void confirmDelete()}
            />
        </>
    );
}
