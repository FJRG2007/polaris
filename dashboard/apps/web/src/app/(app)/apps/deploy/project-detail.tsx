"use client";

/**
 * Architecture: the project's services and how they connect, as a canvas or a
 * list. The project chrome - switchers, section rail, changeset banner - belongs
 * to ProjectShell; this screen is only the environment's contents.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { DeployCanvas } from "./deploy-canvas";
import { ServiceDetail } from "./service-detail";
import { useStagedChanges } from "./staged-changes";
import type { ProjectCapability } from "@polaris/core";
import { isInFlightStatus } from "@/lib/deploy/status";
import { ProjectAccessProvider } from "./access-context";
import { PolarHere } from "@/components/polar/polar-here";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useState, type ReactNode } from "react";
import { List, ShieldCheck, Waypoints } from "lucide-react";
import { pollWhileVisible } from "@polaris/ui";
import {
    EnvironmentServices,
    NewServiceButton,
    type ProjectApp,
    type ProjectSummary
} from "./deploy-view";

/** Raised on the window when the server says a service in the open project changed. */
export const DEPLOY_PROJECT_CHANGED = "polaris:deploy-project-changed";

export function ProjectDetail({
    project,
    canManage,
    capabilities,
    isOwner = true,
    mayExport = true,
    localReady,
    activeEnvironmentId,
    openService
}: {
    project: ProjectSummary;
    canManage: boolean;
    /** What this reader may do in this project, resolved on the server. */
    capabilities: readonly ProjectCapability[];
    /** Whether the reader owns the project, not only holds a part in it. */
    isOwner?: boolean;
    mayExport?: boolean;
    localReady: boolean;
    /** Which environment the shell has selected, resolved from the URL. */
    activeEnvironmentId: string | null;
    /** Service to open on arrival, from the URL - a deploy alert or a shared link. */
    openService?: string | null;
}) {
    const router = useRouter();
    const { changes } = useStagedChanges();
    const refresh = () => router.refresh();

    const environments = project.environments;
    const defaultEnv = environments.find((environment) => environment.isDefault) ?? environments[0];
    // A link that names a service lands on the environment holding it, not on
    // whichever one the project happens to open with.
    const linked = openService
        ? environments.find((environment) =>
              environment.applications.some((app) => app.id === openService)
          )
        : undefined;
    const active =
        linked ??
        environments.find((environment) => environment.id === activeEnvironmentId) ??
        defaultEnv;

    // Something is building or provisioning, so the board has a reason to look again:
    // a deploy finishes on the server with nothing to tell the page about it, and
    // without this the service sat at "deploying" until it was reloaded by hand.
    const settling = environments.some(
        (environment) =>
            environment.applications.some((app) => isInFlightStatus(app.deployStatus)) ||
            environment.databases.some((database) => isInFlightStatus(database.status))
    );
    // A service changed anywhere else - a deck key, the assistant, a build
    // finishing, another tab - is pushed by the server and the board redraws
    // within a moment; the polls above stay as the fallback. One connection per
    // tab, let go while the tab is hidden and read once when it is seen again.
    useEffect(() => {
        let source: EventSource | null = null;
        let last = 0;
        let trailing: ReturnType<typeof setTimeout> | null = null;
        const wake = () => {
            window.dispatchEvent(new CustomEvent(DEPLOY_PROJECT_CHANGED));
            const wait = last + 1000 - Date.now();
            if (wait <= 0) {
                last = Date.now();
                router.refresh();
            } else if (!trailing) {
                trailing = setTimeout(() => {
                    trailing = null;
                    last = Date.now();
                    router.refresh();
                }, wait);
            }
        };
        const open = () => {
            if (
                source ||
                document.visibilityState === "hidden" ||
                typeof EventSource === "undefined"
            )
                return;
            const next = new EventSource(
                `/api/deploy/projects/stream?projectId=${encodeURIComponent(project.id)}`
            );
            let opened = false;
            next.onopen = () => {
                if (opened) wake();
                opened = true;
            };
            next.onmessage = wake;
            next.onerror = () => {
                if (next.readyState === EventSource.CLOSED && source === next) source = null;
            };
            source = next;
        };
        const onVisibility = () => {
            if (document.visibilityState === "hidden") {
                source?.close();
                source = null;
            } else if (!source) {
                open();
                wake();
            }
        };
        open();
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            document.removeEventListener("visibilitychange", onVisibility);
            if (trailing) clearTimeout(trailing);
            source?.close();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [project.id]);

    useEffect(() => {
        if (!settling) return;
        return pollWhileVisible(refresh, 3000);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [settling]);

    const t = useTranslations("deployProject");
    const [view, setView] = useState<"canvas" | "list">("canvas");
    const [detailAppId, setDetailAppId] = useState<string | null>(openService ?? null);
    // A link that names a service while the board is already open - the project
    // summary's last deploy, say - opens it too, not only a fresh arrival.
    useEffect(() => {
        if (openService) setDetailAppId(openService);
    }, [openService]);

    // Derived rather than stored, so refreshed data reaches the open panel (e.g.
    // after removing a domain) and a deleted service closes it instead of leaving
    // a stale snapshot on screen.
    const detailApp =
        environments.flatMap((env) => env.applications).find((app) => app.id === detailAppId) ??
        null;

    // Ids queued for removal, so the canvas and the list can both mark them and
    // the panel can say so rather than offering a second delete. Read from the
    // shell's context rather than the server prop, so staging one marks it here
    // straight away instead of on the next full load.
    const stagedIds = new Set(changes.map((change) => change.targetId));

    /** Open or close the service panel, keeping the URL on the service so the page
     *  can be linked to, reloaded and shared where it was left. Written straight to
     *  history rather than navigated, since the panel is already rendered. */
    function showService(app: ProjectApp | null, at?: "server") {
        setDetailAppId(app?.id ?? null);
        const url = new URL(window.location.href);
        if (app) url.searchParams.set("service", app.id);
        else url.searchParams.delete("service");
        // A linked tab (`?tab=vulnerabilities`) is for the service it opened.
        url.searchParams.delete("tab");
        url.searchParams.delete("at");
        if (app && at) {
            url.searchParams.set("tab", "settings");
            url.searchParams.set("at", at);
        }
        window.history.replaceState(null, "", url);
    }

    const can = (capability: ProjectCapability): boolean => capabilities.includes(capability);

    return (
        <ProjectAccessProvider capabilities={capabilities} isOwner={isOwner} mayExport={mayExport}>
            <div className="flex w-full flex-col gap-4">
                {!localReady && canManage && (
                    <div className="rounded-lg border border-warning-edge bg-warning-soft px-4 py-3 text-sm text-muted-foreground">
                        {t.rich("detail.localNotReady", {
                            daemon: "polaris-hostd",
                            code: (chunks) => (
                                <code
                                    key="hostd"
                                    className="rounded bg-muted px-1 py-0.5 text-xs text-foreground"
                                >
                                    {chunks}
                                </code>
                            )
                        })}
                    </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                        {active && <EnvSummary environment={active} />}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <PolarHere
                            about={{ kind: "deploy project", id: project.id, name: project.name }}
                            canManage={canManage}
                        />
                        {canManage && can("service.create") && active && (
                            <NewServiceButton environmentId={active.id} onChanged={refresh} />
                        )}
                        {canManage && (
                            <Link
                                href={`/firewall?scope=project&id=${project.id}`}
                                aria-label={t("detail.firewall")}
                                title={t("detail.firewall")}
                                className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                                <ShieldCheck className="size-4" />
                            </Link>
                        )}
                        <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
                            <ViewToggle
                                active={view === "canvas"}
                                label={t("detail.canvasView")}
                                onSelect={() => setView("canvas")}
                                icon={<Waypoints className="size-4" />}
                            />
                            <ViewToggle
                                active={view === "list"}
                                label={t("detail.listView")}
                                onSelect={() => setView("list")}
                                icon={<List className="size-4" />}
                            />
                        </div>
                    </div>
                </div>

                {active ? (
                    view === "canvas" ? (
                        <DeployCanvas
                            environment={active}
                            canManage={canManage}
                            stagedIds={stagedIds}
                            onOpenService={showService}
                            openDatabase={openService}
                        />
                    ) : (
                        <EnvironmentServices
                            environment={active}
                            canManage={canManage}
                            stagedIds={stagedIds}
                            onChanged={refresh}
                            onOpenService={showService}
                        />
                    )
                ) : (
                    <p className="text-sm text-muted-foreground">{t("detail.noEnvironments")}</p>
                )}

                {detailApp && (
                    <ServiceDetail
                        app={detailApp}
                        project={{ id: project.id, name: project.name }}
                        staged={stagedIds.has(detailApp.id)}
                        onChanged={refresh}
                        onClose={() => showService(null)}
                    />
                )}
            </div>
        </ProjectAccessProvider>
    );
}

function ViewToggle({
    active,
    label,
    icon,
    onSelect
}: {
    active: boolean;
    label: string;
    icon: ReactNode;
    onSelect: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onSelect}
            aria-label={label}
            title={label}
            aria-pressed={active}
            className={`rounded p-1.5 transition-colors ${active ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        >
            {icon}
        </button>
    );
}

/** A tinted chip summarizing how many of the environment's services are online. */
function EnvSummary({ environment }: { environment: ProjectSummary["environments"][number] }) {
    const t = useTranslations("deployProject");
    const online =
        // Up now, not merely deployed once: a stopped service is not online.
        environment.applications.filter((app) => app.runState === "running").length +
        environment.databases.filter((db) =>
            ["running", "active", "healthy", "ready"].includes(db.status.toLowerCase())
        ).length;
    const total = environment.applications.length + environment.databases.length;
    const partial = total > 0 && online < total;
    const chip =
        total === 0
            ? "border-border/60 bg-surface text-muted-foreground"
            : partial
              ? "border-warning-edge bg-warning-soft text-warning-ink"
              : "border-success-edge bg-success-soft text-success-ink";
    const dot =
        total === 0 ? "bg-muted-foreground" : partial ? "bg-warning-solid" : "bg-success-solid";
    return (
        <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${chip}`}
        >
            <span className={`size-1.5 rounded-full ${dot} ${partial ? "animate-pulse" : ""}`} />
            {total === 0 ? t("detail.noServices") : t("detail.online", { online, total })}
        </span>
    );
}
