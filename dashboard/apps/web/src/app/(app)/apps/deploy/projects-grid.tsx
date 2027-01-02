"use client";

/**
 * Deploy landing: a Railway-style grid of project cards. Each card previews its
 * default environment's services as brand-icon tiles over a dotted canvas and
 * shows an "N/M services online" status. Clicking a card opens the project.
 */

import { projectDepartures } from "./project-departures";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ServiceIcon, type ServiceKind } from "./deploy-view";
import { AttentionPanel } from "./attention-panel";
import { RecycleBinButton } from "./recycle-bin";
import { ImportSiteButton } from "./import-site";
import { VariableGroupsButton } from "./variable-groups";
import { deploySampleAction } from "./sample-actions";
import { createProjectAction, deleteProjectAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { openLink } from "@/lib/open-link";
import {
    forwardRef,
    useEffect,
    useMemo,
    useState,
    useTransition,
    type ComponentPropsWithoutRef,
    type ReactNode
} from "react";
import {
    Copy,
    ExternalLink,
    LayoutGrid,
    List,
    Loader2,
    Plus,
    Rocket,
    Search,
    Settings,
    Share2,
    KeyRound,
    SquareArrowOutUpRight,
    Tag,
    Trash2
} from "lucide-react";
import {
    Button,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuTrigger,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    cn,
    MenuShortcut,
    ShortcutHint,
    shortcutPressed,
    pollWhileVisible,
    useResetOnOpen
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

export interface ProjectCardData {
    id: string;
    /** False when an access limit keeps the reader from sharing or deleting it. */
    manageable?: boolean;
    name: string;
    environmentName: string;
    /** Where a picture of its site is, once one was taken. */
    preview?: string;
    services: ServiceKind[];
    online: number;
    /** Services building or provisioning right now: what the card reports instead of
     *  a count that has not moved yet, and what keeps the page looking again. */
    deploying: number;
    total: number;
    /** Normalized labels the list filters on. */
    tags: string[];
    /** Its services' labels, which find the project too. */
    serviceTags: string[];
}

/** The projects carrying a tag, themselves or on a service, or all of them
 *  when none is picked. */
export function filterByTag<T extends { tags: string[]; serviceTags?: string[] }>(
    items: readonly T[],
    tag: string | null
): T[] {
    return tag === null
        ? [...items]
        : items.filter((item) => item.tags.includes(tag) || (item.serviceTags ?? []).includes(tag));
}

const PROJECT_FIELDS: readonly SearchField<ProjectCardData>[] = [
    { text: (project) => project.name },
    { text: (project) => project.tags.join(" ") },
    { text: (project) => project.serviceTags.join(" ") }
];

export function ProjectsGrid({
    projects,
    canManage,
    localReady,
    canCreateHere = canManage,
    canAddProject = canManage,
    isolationOffered = 0
}: {
    projects: ProjectCardData[];
    canManage: boolean;
    /** False under an access limit: a new project would be outside it. */
    canAddProject?: boolean;
    localReady: boolean;
    /** Environments still on the machine-wide network that Deploy settings
     *  offers to close (see `lib/deploy/network-isolation.ts`). */
    isolationOffered?: number;
    /** Whether the reader may make a project on the open shelf - the import's own check. */
    canCreateHere?: boolean;
}) {
    const router = useRouter();
    const t = useTranslations("deploy");
    const tSafety = useTranslations("deploySafety");
    const tRegistries = useTranslations("deployRegistries");
    const t2 = useTranslations("deployConfig");
    const [layout, setLayout] = useState<"grid" | "list">("grid");
    const [search, setSearch] = useState("");
    const [tag, setTag] = useState<string | null>(null);
    // Projects whose delete is in flight. Deleting one now takes its services off
    // their servers as well as its rows out of the database, which is seconds of
    // work - the card goes when the reader asks for it to go, and comes back with
    // an explanation if the server refuses.
    const [removing, setRemoving] = useState<string[]>([]);
    const leaving = projectDepartures.useLeaving();
    const [failure, setFailure] = useState<{ name: string; message: string } | null>(null);
    const [, startTransition] = useTransition();

    // The delete lives here rather than on the card, because the card is the
    // thing being removed: it unmounts the moment the delete is optimistic, and a
    // failure reported from inside it would have nowhere left to appear.
    function deleteProject(project: ProjectCardData): void {
        setFailure(null);
        setRemoving((ids) => [...ids, project.id]);
        startTransition(async () => {
            const result = await deleteProjectAction(project.id);
            if (result?.error) {
                setRemoving((ids) => ids.filter((id) => id !== project.id));
                setFailure({ name: project.name, message: result.error });
                return;
            }
            router.refresh();
        });
    }

    // Look again while any project has a build running: it finishes on the server,
    // which has no way to say so, and the card would otherwise sit on the count it
    // was rendered with until the page was reloaded.
    const settling = projects.some((project) => project.deploying > 0);
    useEffect(() => {
        if (!settling) return;
        return pollWhileVisible(() => router.refresh(), 3000);
    }, [settling, router]);

    const kept = useMemo(
        () =>
            projects.filter(
                (project) => !removing.includes(project.id) && !leaving.has(project.id)
            ),
        [projects, removing, leaving]
    );
    const allTags = useMemo(
        () =>
            [
                ...new Set(kept.flatMap((project) => [...project.tags, ...project.serviceTags]))
            ].sort(),
        [kept]
    );
    // A tag that no project carries any more stops filtering instead of emptying the list.
    const activeTag = tag !== null && allTags.includes(tag) ? tag : null;
    const filtered = useMemo(
        () => searchItems(filterByTag(kept, activeTag), search, PROJECT_FIELDS),
        [kept, search, activeTag]
    );
    const count = kept.length;

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("projects.title")}
                </h1>
                <div data-tour="deploy.create" className="flex flex-wrap items-center gap-2">
                    <RecycleBinButton canManage={canManage} />
                    <Button asChild variant="outline">
                        <Link href="/apps/deploy/settings">
                            <Settings className="size-4" />
                            {tSafety("binSettings.open")}
                        </Link>
                    </Button>
                    <Button asChild variant="outline">
                        <Link href="/apps/deploy/registries">
                            <KeyRound className="size-4" />
                            {tRegistries("open")}
                        </Link>
                    </Button>
                    <VariableGroupsButton />
                    {canAddProject && (
                        <>
                            <ImportSiteButton allowed={canCreateHere} />
                            <CreateProjectButton />
                        </>
                    )}
                </div>
            </div>

            {canManage && isolationOffered > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3 text-sm">
                    <p className="min-w-0 text-muted-foreground">
                        {tSafety("isolation.homeNotice", { count: isolationOffered })}
                    </p>
                    <Button asChild size="sm" variant="outline">
                        <Link href="/apps/deploy/settings">{tSafety("isolation.review")}</Link>
                    </Button>
                </div>
            )}

            {failure && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-danger-edge bg-danger-soft px-4 py-3 text-sm text-danger-ink">
                    <p>
                        {t("projects.notDeleted", { name: failure.name, reason: failure.message })}
                    </p>
                    <Button size="sm" variant="ghost" onClick={() => setFailure(null)}>
                        {t("projects.dismiss")}
                    </Button>
                </div>
            )}

            {!localReady && canManage && (
                <div className="rounded-lg border border-warning-edge bg-warning-soft px-4 py-3 text-sm text-muted-foreground">
                    {t.rich("projects.localNotReady", {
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

            {projects.length > 0 && <AttentionPanel />}

            <div data-tour="deploy.search" className="flex items-center justify-between gap-2">
                <div className="relative max-w-xs flex-1">
                    <Search className="absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t("projects.search", { count })}
                        className="h-8 ps-8"
                    />
                </div>
                <div className="flex shrink-0 items-center gap-3">
                    {allTags.length > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="outline" aria-label={t2("tags.filter")}>
                                    <Tag className="size-4" />
                                    <span className="max-w-[8rem] truncate">
                                        {activeTag ?? t2("tags.all")}
                                    </span>
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                align="end"
                                className="max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto overscroll-contain"
                            >
                                <DropdownMenuItem onSelect={() => setTag(null)}>
                                    {t2("tags.all")}
                                </DropdownMenuItem>
                                {allTags.map((one) => (
                                    <DropdownMenuItem key={one} onSelect={() => setTag(one)}>
                                        <span className="truncate" title={one}>
                                            {one}
                                        </span>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
                        <button
                            type="button"
                            onClick={() => setLayout("grid")}
                            aria-label={t("projects.gridView")}
                            className={`rounded p-1.5 transition-colors ${layout === "grid" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                        >
                            <LayoutGrid className="size-4" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setLayout("list")}
                            aria-label={t("projects.listView")}
                            className={`rounded p-1.5 transition-colors ${layout === "list" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                        >
                            <List className="size-4" />
                        </button>
                    </div>
                </div>
            </div>

            {count === 0 ? (
                <div
                    className="relative flex flex-col items-center gap-3 overflow-hidden rounded-xl border border-border/60 px-6 py-24 text-center"
                    style={DOT_CANVAS}
                >
                    <div
                        className="pointer-events-none absolute inset-0"
                        style={{
                            background:
                                "radial-gradient(120% 90% at 50% 40%, transparent 45%, hsl(var(--background)) 100%)"
                        }}
                    />
                    <span className="relative grid size-12 place-items-center rounded-xl border border-border bg-card text-primary">
                        <Rocket className="size-5" />
                    </span>
                    <div className="relative">
                        <h2 className="text-sm font-medium">{t("projects.emptyTitle")}</h2>
                        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                            {t("projects.emptyHint")}
                        </p>
                    </div>
                    {localReady && canCreateHere && canAddProject && <SampleAppButton />}
                </div>
            ) : filtered.length === 0 ? (
                <p className="py-16 text-center text-sm text-muted-foreground">
                    {t("projects.noMatch", { search })}
                </p>
            ) : layout === "grid" ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {filtered.map((project) => (
                        <ProjectMenu
                            key={project.id}
                            project={project}
                            canManage={canManage}
                            onDelete={deleteProject}
                        >
                            <ProjectCard project={project} />
                        </ProjectMenu>
                    ))}
                </div>
            ) : (
                <div className="flex flex-col gap-2">
                    {filtered.map((project) => (
                        <ProjectMenu
                            key={project.id}
                            project={project}
                            canManage={canManage}
                            onDelete={deleteProject}
                        >
                            <ProjectRow project={project} />
                        </ProjectMenu>
                    ))}
                </div>
            )}
        </div>
    );
}

/**
 * Right-click on a project. The menu opens what the card already opens, plus the
 * things that would otherwise mean going into the project first - its settings,
 * its id, and deleting it.
 *
 * Delete is the reason this exists in the shape it does: it is the one entry that
 * cannot be undone, so it sits below a separator, reads in the danger tone, and
 * leads to a dialog that will not proceed until the project's name is typed out.
 */
function ProjectMenu({
    project,
    canManage,
    onDelete,
    children
}: {
    project: ProjectCardData;
    canManage: boolean;
    /** Handed up to the grid, which owns the removal: this card is gone the
     *  moment the delete is confirmed, and cannot report how it went. */
    onDelete: (project: ProjectCardData) => void;
    children: ReactNode;
}) {
    const router = useRouter();
    const t = useTranslations("deploy");
    const [confirming, setConfirming] = useState(false);

    const href = `/apps/deploy/${project.id}`;

    function remove() {
        setConfirming(false);
        onDelete(project);
    }

    return (
        <>
            <ContextMenu>
                <ContextMenuTrigger
                    asChild
                    // What the menu says the keys do, they do on the focused card:
                    // Delete asks, as the item does; Enter is the card's own link.
                    onKeyDown={(event) => {
                        if (!canManage) return;
                        if (!shortcutPressed(event.nativeEvent, "general.delete")) return;
                        event.preventDefault();
                        setConfirming(true);
                    }}
                >
                    {children}
                </ContextMenuTrigger>
                <ContextMenuContent>
                    <ContextMenuLabel>{project.name}</ContextMenuLabel>
                    <ContextMenuItem onSelect={() => router.push(href)}>
                        <ExternalLink className="size-4" /> {t("projects.open")}
                        <MenuShortcut keys="Enter" />
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => openLink(href)}>
                        <SquareArrowOutUpRight className="size-4" /> {t("projects.openNewTab")}
                        <MenuShortcut keys="Mod+Enter" />
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => router.push(`${href}/settings`)}>
                        <Settings className="size-4" /> {t("projects.settings")}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => void writeClipboardText(project.id)}>
                        <Copy className="size-4" /> {t("projects.copyId")}
                    </ContextMenuItem>
                    {canManage && project.manageable !== false && (
                        <>
                            <ContextMenuItem
                                onSelect={() => router.push(`${href}/settings/members`)}
                            >
                                <Share2 className="size-4" /> {t("projects.share")}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem variant="danger" onSelect={() => setConfirming(true)}>
                                <Trash2 className="size-4" /> {t("projects.delete")}
                                <ShortcutHint id="general.delete" />
                            </ContextMenuItem>
                        </>
                    )}
                </ContextMenuContent>
            </ContextMenu>

            <ConfirmDeleteDialog
                open={confirming}
                onOpenChange={setConfirming}
                name={project.name}
                kind="project"
                title={t("projects.deleteTitle")}
                confirmLabel={t("projects.deleteTitle")}
                description={
                    project.total > 0
                        ? t("projects.deleteWithServices", { count: project.total })
                        : t("projects.deleteEmpty")
                }
                onConfirm={remove}
            />
        </>
    );
}

/** How a project reads on its card. A build in progress is what the project is doing,
 *  so it is what the card says: a count of what is up says nothing at all while the
 *  first service is still being made. */
function statusTone(
    project: ProjectCardData,
    t: NamespaceTranslator<"deploy">
): { dot: string; text: string; chip: string; label: string; busy: boolean } {
    const { online, total, deploying } = project;
    const busy = deploying > 0;
    const label = busy
        ? deploying === 1
            ? t("projects.deploying")
            : t("projects.deployingCount", { count: deploying })
        : total === 0
          ? t("projects.noServices")
          : t("projects.online", { online, total });
    if (total === 0) {
        return {
            dot: "bg-muted-foreground",
            text: "text-muted-foreground",
            chip: "border-border/60 bg-surface text-muted-foreground",
            label,
            busy
        };
    }
    if (!busy && online >= total) {
        return {
            dot: "bg-success-solid",
            text: "text-muted-foreground",
            chip: "border-success-edge bg-success-soft text-success-ink",
            label,
            busy
        };
    }
    return {
        dot: "bg-warning-solid",
        text: "text-warning-ink",
        chip: "border-warning-edge bg-warning-soft text-warning-ink",
        label,
        busy
    };
}

function ServiceTiles({ services }: { services: ServiceKind[] }) {
    const shown = services.slice(0, 7);
    const overflow = services.length - shown.length;
    return (
        <div className="flex flex-wrap items-center justify-center gap-2">
            {shown.map((kind, index) => (
                <div
                    key={index}
                    className="grid size-9 place-items-center rounded-lg border border-border bg-surface text-foreground"
                >
                    <ServiceIcon kind={kind} className="size-4" />
                </div>
            ))}
            {overflow > 0 && (
                <div className="grid size-9 place-items-center rounded-lg border border-border bg-surface text-xs text-muted-foreground">
                    +{overflow}
                </div>
            )}
        </div>
    );
}

const DOT_CANVAS: React.CSSProperties = {
    backgroundImage:
        "radial-gradient(circle, hsl(var(--muted-foreground) / 0.15) 1px, transparent 1px)",
    backgroundSize: "16px 16px"
};

/**
 * The card, and the row below it, are wrapped by the context-menu trigger, which
 * clones them and hands down its own listeners and ref. That only reaches the DOM
 * if the component passes them on - so both forward their ref and spread whatever
 * they were given onto the anchor. Without this the card renders perfectly and
 * right-clicking it does nothing at all.
 */
const ProjectCard = forwardRef<
    HTMLAnchorElement,
    { project: ProjectCardData } & ComponentPropsWithoutRef<"a">
>(function ProjectCard({ project, className, ...rest }, ref) {
    const t = useTranslations("deploy");
    const status = statusTone(project, t);
    const partial = status.busy || (project.total > 0 && project.online < project.total);
    return (
        <Link
            ref={ref}
            href={`/apps/deploy/${project.id}`}
            className={cn(
                "group flex flex-col overflow-hidden rounded-xl border border-border bg-card transition-colors hover:border-muted-foreground/40 hover:bg-card-hover",
                className
            )}
            {...rest}
        >
            <div className="flex items-center justify-between gap-2 px-4 py-3">
                <h3 className="truncate text-sm font-medium" title={project.name}>
                    {project.name}
                </h3>
                <span
                    className="min-w-0 max-w-full shrink-0 truncate text-xs text-muted-foreground"
                    title={t("projects.services", { count: project.total })}
                >
                    {t("projects.services", { count: project.total })}
                </span>
            </div>
            <div
                className="relative mx-4 flex min-h-44 flex-1 items-center justify-center overflow-hidden rounded-lg border border-border/60"
                style={DOT_CANVAS}
            >
                {project.total === 0 ? (
                    <span className="text-xs text-muted-foreground">
                        {t("projects.emptyProject")}
                    </span>
                ) : (
                    <ProjectPreview project={project} />
                )}
            </div>
            {project.tags.length > 0 && (
                <div className="flex min-w-0 flex-wrap gap-1 px-4 pt-3">
                    {project.tags.map((tag) => (
                        <span
                            key={tag}
                            className="max-w-[8rem] truncate rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
                            title={tag}
                        >
                            {tag}
                        </span>
                    ))}
                </div>
            )}
            <div className="flex items-center justify-between gap-2 px-4 py-3">
                <span
                    className="truncate text-xs text-muted-foreground"
                    title={project.environmentName}
                >
                    {project.environmentName}
                </span>
                <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${status.chip}`}
                >
                    <span
                        className={`size-1.5 rounded-full ${status.dot} ${partial ? "animate-pulse" : ""}`}
                    />
                    {status.label}
                </span>
            </div>
        </Link>
    );
});

/** What its site looks like, with what it is made of over a corner; without a picture,
 *  what it is made of alone. */
function ProjectPreview({ project }: { project: ProjectCardData }) {
    const [broken, setBroken] = useState<string | null>(null);
    if (!project.preview || broken === project.preview)
        return <ServiceTiles services={project.services} />;
    return (
        <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={project.preview}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                onError={() => setBroken(project.preview ?? null)}
                className="absolute inset-0 size-full object-cover object-top"
            />
            <span className="absolute bottom-2 start-2 flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1">
                {project.services.slice(0, 5).map((kind, index) => (
                    <ServiceIcon key={index} kind={kind} className="size-3.5 text-muted-foreground" />
                ))}
                {project.services.length > 5 && (
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                        +{project.services.length - 5}
                    </span>
                )}
            </span>
        </>
    );
}

const ProjectRow = forwardRef<
    HTMLAnchorElement,
    { project: ProjectCardData } & ComponentPropsWithoutRef<"a">
>(function ProjectRow({ project, className, ...rest }, ref) {
    const t = useTranslations("deploy");
    const status = statusTone(project, t);
    return (
        <Link
            ref={ref}
            href={`/apps/deploy/${project.id}`}
            className={cn(
                "flex items-center gap-4 rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:border-muted-foreground/40",
                className
            )}
            {...rest}
        >
            <span className="flex-1 truncate text-sm font-medium" title={project.name}>
                {project.name}
            </span>
            <div className="flex items-center gap-1.5">
                {project.services.slice(0, 5).map((kind, index) => (
                    <ServiceIcon key={index} kind={kind} className="size-4 text-muted-foreground" />
                ))}
            </div>
            <span className="flex items-center gap-2 text-xs">
                <span
                    className={`size-1.5 rounded-full ${status.dot} ${status.busy ? "animate-pulse" : ""}`}
                />
                <span className="text-muted-foreground">{project.environmentName}</span>
                <span className={status.text}>{status.label}</span>
            </span>
        </Link>
    );
});

/** One click from an empty page to an app that opens, on its own build log. */
function SampleAppButton() {
    const router = useRouter();
    const t = useTranslations("deploy");
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);

    function start() {
        setError(null);
        startTransition(async () => {
            const result = await deploySampleAction().catch(() => ({
                error: t("projects.sampleFailed")
            }));
            if (!("projectId" in result) || !result.projectId || !result.applicationId) {
                setError(result.error ?? t("projects.sampleFailed"));
                return;
            }
            const query = new URLSearchParams({ service: result.applicationId });
            if (result.deploymentId) query.set("deployment", result.deploymentId);
            router.push(`/apps/deploy/${result.projectId}?${query}`);
        });
    }

    return (
        <div className="relative flex flex-col items-center gap-2">
            <Button size="sm" variant="outline" onClick={start} disabled={pending}>
                {pending ? (
                    <Loader2 className="size-4 animate-spin" />
                ) : (
                    <Rocket className="size-4" />
                )}{" "}
                {t("projects.sample")}
            </Button>
            <p className="max-w-sm text-xs text-muted-foreground">{t("projects.sampleHint")}</p>
            {error && (
                <p className="max-w-sm text-sm text-danger" role="alert">
                    {error}
                </p>
            )}
        </div>
    );
}

function CreateProjectButton() {
    const router = useRouter();
    const t = useTranslations("deploy");
    const [open, setOpen] = useState(false);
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
            setOpen(false);
            if (result.id) router.push(`/apps/deploy/${result.id}`);
            else router.refresh();
        });
    }

    return (
        <>
            <Button onClick={() => setOpen(true)}>
                <Plus className="size-4" /> {t("projects.new")}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("projects.newTitle")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">
                                {t("projects.name")}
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
                            <Button variant="ghost" onClick={() => setOpen(false)}>
                                {t("projects.cancel")}
                            </Button>
                            <Button onClick={submit} disabled={pending || !name.trim()}>
                                {pending && <Loader2 className="size-4 animate-spin" />}{" "}
                                {t("projects.create")}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
