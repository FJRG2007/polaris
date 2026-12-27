"use client";

/**
 * The frame every screen inside a project sits in.
 *
 * Three things live here because they belong to the project rather than to any
 * one of its screens: the project and environment switchers (portalled into the
 * app header, inline beside the app switcher or behind one button on a narrow
 * bar), the section rail, and the changeset banner.
 *
 * The selected environment is held in the URL rather than in state, so it
 * survives moving between sections, reloading, and being sent to somebody else -
 * and so a page can read it server-side without the shell having to hand it down.
 */

import Link from "next/link";
import { SECTIONS } from "./project-sections";
import { createProjectAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TabAttentionDot } from "./attention-dot";
import { HeaderPortal } from "@/components/header-portal";
import { useState, useTransition, type ReactNode } from "react";
import type { StagedChangeView } from "@/lib/deploy-staged-changes";
import type { EnvironmentGlance } from "@/lib/deploy/project-glance";
import { ProjectGlanceBar, useProjectGlance } from "./project-glance-bar";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { StagedChangesBanner, StagedChangesProvider } from "./staged-changes";
import { SyncDialog } from "./settings/sync-dialog";
import { ArrowLeftRight } from "lucide-react";
import {
    NEW_ENVIRONMENT,
    NewEnvironmentDialog,
    newEnvironmentOption
} from "./new-environment-dialog";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    newOption,
    ScrollRow,
    Select,
    useResetOnOpen
} from "@polaris/ui";

/** Picking this opens the create dialog instead of switching to it. */
const NEW_PROJECT = "__new_project__";

export interface ShellEnvironment {
    id: string;
    name: string;
    isDefault: boolean;
}

export interface ShellProject {
    id: string;
    name: string;
    environments: ShellEnvironment[];
    /** Each reachable environment's summary, keyed by its id. */
    glance?: Record<string, EnvironmentGlance>;
}

const NO_GLANCE: Record<string, EnvironmentGlance> = {};

export function ProjectShell({
    project,
    projects,
    staged,
    canManage,
    canAddProject = canManage,
    syncEnvironmentIds = [],
    children
}: {
    project: ShellProject;
    projects: { id: string; name: string }[];
    staged: StagedChangeView[];
    canManage: boolean;
    canAddProject?: boolean;
    /** Environments the reader may sync between: deploy rights in each. */
    syncEnvironmentIds?: readonly string[];
    children: ReactNode;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const search = useSearchParams();
    const t = useTranslations("deployProject");
    const td = useTranslations("deploy");

    const base = `/apps/deploy/${project.id}`;
    const defaultEnv =
        project.environments.find((environment) => environment.isDefault) ??
        project.environments[0];
    // A link that names an environment wins; otherwise the project's default. An
    // id belonging to another project simply falls back rather than 404ing.
    const requested = search.get("env");
    const active =
        project.environments.find((environment) => environment.id === requested) ??
        defaultEnv ??
        null;

    const [showNewProject, setShowNewProject] = useState(false);

    const [syncing, setSyncing] = useState(false);
    const [showNewEnv, setShowNewEnv] = useState(false);
    const glanceByEnvironment = useProjectGlance(project.id, project.glance ?? NO_GLANCE);
    const glance = active ? glanceByEnvironment[active.id] : undefined;

    /** Move to a section, carrying the environment so switching screen never
     *  silently puts the reader on a different one. */
    function sectionHref(path: string): string {
        const suffix = active && !active.isDefault ? `?env=${active.id}` : "";
        return `${base}${path}${suffix}`;
    }

    function serviceHref(applicationId: string): string {
        const href = sectionHref("");
        return `${href}${href.includes("?") ? "&" : "?"}service=${encodeURIComponent(applicationId)}`;
    }

    function selectEnvironment(id: string): void {
        if (id === NEW_ENVIRONMENT) {
            setShowNewEnv(true);
            return;
        }
        const params = new URLSearchParams(search.toString());
        params.set("env", id);
        // A service panel belongs to the environment being left, so it does not
        // travel with the switch.
        params.delete("service");
        router.push(`${pathname}?${params.toString()}`);
    }

    const newProjectOption = canAddProject ? [newOption(NEW_PROJECT, t("shell.newProject"))] : [];
    const newEnvOption = newEnvironmentOption(canManage, td("newEnvironment.option"));

    const projectSelect = (
        <Select
            value={project.id}
            onValueChange={(id) =>
                id === NEW_PROJECT ? setShowNewProject(true) : router.push(`/apps/deploy/${id}`)
            }
            options={[
                ...projects.map((item) => ({ value: item.id, label: item.name })),
                ...newProjectOption
            ]}
            className="h-8 min-w-0 flex-1 font-medium tb-md:w-44 tb-md:min-w-[11rem] tb-md:flex-none"
            aria-label={t("shell.project")}
        />
    );
    const environmentSelect = (
        <Select
            value={active?.id ?? ""}
            onValueChange={selectEnvironment}
            options={[
                ...project.environments.map((environment) => ({
                    value: environment.id,
                    label: environment.name
                })),
                ...newEnvOption
            ]}
            className="h-8 min-w-0 flex-1 tb-md:w-52 tb-md:min-w-[13rem] tb-md:flex-none"
            aria-label={t("shell.environment")}
        />
    );

    // Railway puts Sync beside the environment switcher; so does this, for the
    // environments the reader may sync, disabled with why when there is no
    // second one.
    const syncable = project.environments.filter((environment) =>
        syncEnvironmentIds.includes(environment.id)
    );
    const canSync = active !== null && syncEnvironmentIds.includes(active.id);
    const syncButton = canSync ? (
        <Button
            variant="outline"
            size="sm"
            className="h-8 shrink-0"
            disabled={syncable.length < 2}
            onClick={() => setSyncing(true)}
            title={syncable.length < 2 ? t("shell.syncNeedsTwo") : t("shell.syncHint")}
            aria-label={t("shell.sync")}
        >
            <ArrowLeftRight className="size-4 shrink-0" />
            {/* Always in the bar: the label follows the bar's width, never the screen's. */}
            <span className="hidden tb-sm:inline">{t("shell.sync")}</span>
        </Button>
    ) : null;

    return (
        <StagedChangesProvider projectId={project.id} initial={staged}>
            <div className="flex w-full flex-col gap-4">
                {/* The switchers sit in the top bar: inline where there is room beside
                the app switcher, behind one button that opens them where there is
                not. Sync stays in the bar at every width, so its dialog never opens
                over the switchers' own sheet. */}
                <HeaderPortal
                    scopes={[
                        {
                            key: "project",
                            label: t("shell.project"),
                            control: projectSelect,
                            value: project.name
                        },
                        {
                            key: "environment",
                            label: t("shell.environment"),
                            control: environmentSelect,
                            value: active?.name ?? ""
                        }
                    ]}
                    actions={syncButton}
                />

                <SyncDialog
                    environments={syncable}
                    environment={syncing && active ? active : null}
                    onClose={() => setSyncing(false)}
                />

                {canManage && active && (
                    <StagedChangesBanner
                        projectId={project.id}
                        environmentId={active.id}
                        environments={project.environments}
                    />
                )}

                {active && (
                    <ProjectGlanceBar
                        environmentId={active.id}
                        glance={glance}
                        serviceHref={serviceHref}
                    />
                )}

                <div className="flex flex-col gap-4 lg:flex-row lg:gap-6">
                    <ProjectNav
                        base={base}
                        pathname={pathname}
                        sectionHref={sectionHref}
                        attention={glance?.attention.length ?? 0}
                    />
                    <div className="min-w-0 flex-1">{children}</div>
                </div>

                <NewProjectDialog open={showNewProject} onOpenChange={setShowNewProject} />
                <NewEnvironmentDialog
                    projectId={project.id}
                    open={showNewEnv}
                    onOpenChange={setShowNewEnv}
                    onCreated={(id) => selectEnvironment(id)}
                    environments={project.environments}
                />
            </div>
        </StagedChangesProvider>
    );
}

/**
 * The section rail. A column beside the content on a wide screen; a scrolling
 * row of the same links above it on a narrow one, where a vertical rail would
 * cost more height than the content it introduces.
 */
function ProjectNav({
    base,
    pathname,
    sectionHref,
    attention
}: {
    base: string;
    pathname: string;
    sectionHref: (path: string) => string;
    /** Services in this environment that need a look - a dot on Architecture, where they are. */
    attention: number;
}) {
    const t = useTranslations("deployProject");

    function isActive(path: string): boolean {
        const target = `${base}${path}`;
        // The root is the only one that must match exactly, or it would stay lit
        // while a sibling section is open.
        return path === ""
            ? pathname === base
            : pathname === target || pathname.startsWith(`${target}/`);
    }

    return (
        <nav className="lg:w-52 lg:shrink-0">
            <ScrollRow
                as="ul"
                className="-mx-1 flex gap-1 px-1 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pb-0"
            >
                {SECTIONS.map((section) => {
                    const active = isActive(section.path);
                    const Icon = section.icon;
                    return (
                        <li key={section.label} className="shrink-0 lg:shrink">
                            <Link
                                href={sectionHref(section.path)}
                                title={t(section.hint)}
                                aria-current={active ? "page" : undefined}
                                className={cn(
                                    "flex items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm transition-colors hover:bg-muted",
                                    active
                                        ? "bg-muted font-medium text-foreground"
                                        : "text-muted-foreground"
                                )}
                            >
                                <Icon className="size-4 shrink-0" />
                                {t(section.label)}
                                {section.path === "" && attention > 0 && (
                                    <TabAttentionDot
                                        label={t("shell.attention", { count: attention })}
                                        className="ms-auto"
                                    />
                                )}
                            </Link>
                        </li>
                    );
                })}
            </ScrollRow>
        </nav>
    );
}

function NewProjectDialog({
    open,
    onOpenChange
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const router = useRouter();
    const t = useTranslations("deployProject");
    const [name, setName] = useState("");
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setName("");
        setError(null);
    });
    const [pending, startTransition] = useTransition();

    function submit() {
        if (!name.trim()) return;
        setError(null);
        startTransition(async () => {
            const result = await createProjectAction({ name });
            if (result.error) {
                setError(result.error);
                return;
            }
            setName("");
            onOpenChange(false);
            if (result.id) router.push(`/apps/deploy/${result.id}`);
            else router.refresh();
        });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("shell.newProject")}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("shell.name")}
                        </span>
                        <Input
                            autoFocus
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            // i18n-ignore: an example project name
                            placeholder="my-project"
                            onKeyDown={(event) => event.key === "Enter" && submit()}
                        />
                    </label>
                    {error && <p className="text-sm text-danger">{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("shell.cancel")}
                        </Button>
                        <Button onClick={submit} disabled={pending || !name.trim()}>
                            {t("shell.create")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
