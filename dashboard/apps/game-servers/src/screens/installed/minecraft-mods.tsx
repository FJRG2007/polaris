"use client";

/**
 * Mods and plugins, browsed the way a marketplace is browsed.
 *
 * The server installs what its MODRINTH_PROJECTS lists when it boots and removes
 * what has been taken off it, so this screen edits that list rather than pushing
 * files into a running container - which means the list here and what is actually
 * loaded cannot drift apart, and applying it is the same restart as any other
 * setting.
 *
 * What changed is everything around that. A search box over the whole of Modrinth
 * offers a server the things it cannot run: a mod for another loader, a plugin
 * with no build for the release this server is on, a client-side mod that does
 * nothing on a server at all. None of those fail loudly - they fail as a server
 * that boots without the thing, hours later. So the server's own software and
 * version are part of every query, what is already installed is shown as the
 * projects they are rather than as a column of slugs, and the incompatibilities
 * the publishers themselves declare are read back and shown before the restart
 * instead of after it.
 */

import { readPackLoaderAction, updateServerSettingsAction } from "./minecraft-actions";
import { isModpackType } from "../../lib/minecraft/runtime";
import { useGameText, useSchemaText } from "../game-text";
import { memoryChangeSentence } from "../../lib/minecraft/memory-plan";
import { useCallback, useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { PROJECTS_KEY, SOFTWARE_KEY, VERSION_KEY } from "../../lib/minecraft/join-guard";
import type { RefusedPlugin } from "../../lib/minecraft/plugin-load";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    FloatingSaveBar,
    Input,
    ScrollRow,
    Select,
    Skeleton
} from "@polaris/ui";
import Link from "next/link";
import {
    ArrowUpCircle,
    Download,
    ExternalLink,
    FolderCog,
    Loader2,
    Plus,
    RotateCw,
    Search,
    Trash2,
    TriangleAlert
} from "lucide-react";
import { ProjectIcon } from "./minecraft-project-icon";
import * as modrinth from "../../lib/minecraft/modrinth";
import { MinecraftClientMods } from "./minecraft-client-mods";
import { hostUi } from "@polaris/app-host/client";
import type { AppHostTypes } from "@polaris/app-host";

const { useConfirm } = hostUi.confirmDialog;
const { readSnapshot, writeSnapshot, dropSnapshots } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;
type InstalledAppSetting = AppHostTypes["InstalledAppSetting"];

const DEPENDENCIES_KEY = "MODRINTH_DOWNLOAD_DEPENDENCIES";
const SEARCH_DEBOUNCE_MS = 400;
/** How old a kept reading of this screen may be and still be painted. */
const KEPT_MODS_MS = 24 * 3_600_000;

/** Everything the installed list is drawn from, as one kept reading. */
interface ModListReading {
    readonly projects: InstalledRow[];
    readonly conflicts: modrinth.ModrinthConflict[];
    readonly requires: modrinth.ModrinthRequirement[];
    readonly refused: RefusedPlugin[];
}

/**
 * Where the last reading of one list on one server is kept.
 *
 * The list itself is part of the key: a reading describes those entries and no
 * others, so an edit asks a different question rather than overwriting an
 * answer that is still true for the list it was taken for.
 */
export function modListKey(subject: string, entries: readonly string[]): string {
    return `server-mods:${subject}:${entries.join(",")}`;
}

/** Where the last answer to one browse of the marketplace is kept. */
export function modBrowseKey(subject: string, term: string, tag: string): string {
    return `server-mods-browse:${subject}:${tag}:${term.trim()}`;
}

/** A version the browse can actually filter on. `LATEST` is the default and names
 *  no particular release, so nothing is filtered by it and nothing is claimed
 *  about whether an installed project fits. */
function pinnedVersion(value: string | undefined): string {
    const version = (value ?? "").trim();
    return /^[0-9][0-9.]*$/.test(version) ? version : "";
}

export function MinecraftMods({
    installedAppId,
    applicationId = null,
    settings,
    playersOnline,
    clientMods = [],
    packCommands = null,
    polarisMods = null,
    polarisModsInstalled = false,
    onSaved
}: {
    installedAppId: string;
    /**
     * The container these mods run in, for the one thing this screen cannot do.
     *
     * A mod is installed here and then configured in its own file - and until
     * now the answer to "where do I turn that setting on" was a shell on the
     * machine. Null for a server that has never been deployed, which has no
     * files yet.
     */
    applicationId?: string | null;
    settings: InstalledAppSetting[];
    playersOnline: number;
    /** The mods the players install and this server does not run. Kept apart from
     *  the list above because the image ends the boot on a mod with no server
     *  side - they are a thing to hand out, not a thing to install here. */
    clientMods?: readonly string[];
    /** The line a player runs to install both lists at once, per system. */
    packCommands?: Readonly<Record<"windows" | "mac" | "linux", string>> | null;
    /** Rows for the mods Polaris carries itself, shown first in the list. They
     *  install on their own rather than through the save below. */
    polarisMods?: ReactNode;
    /** Whether one of those rows is installed, so the list is not empty. */
    polarisModsInstalled?: boolean;
    onSaved: () => void;
}) {
    const schemaText = useSchemaText();
    const t = useGameText("minecraft");
    const projectsSetting = settings.find((setting) => setting.key === PROJECTS_KEY);
    const dependenciesSetting = settings.find((setting) => setting.key === DEPENDENCIES_KEY);
    const serverType = settings.find((setting) => setting.key === SOFTWARE_KEY)?.value ?? "";
    const modpack = isModpackType(serverType);
    /** The loader a modpack's own manifest names. Undefined until it is read, null
     *  when the pack does not say - mods are still kept on the list then, browsed
     *  across every loader rather than refused. */
    const [packLoader, setPackLoader] = useState<string | null | undefined>(undefined);
    useEffect(() => {
        if (!modpack) return;
        let live = true;
        void readPackLoaderAction(installedAppId)
            .catch(() => null)
            .then((found) => {
                if (live) setPackLoader(found);
            });
        return () => {
            live = false;
        };
    }, [installedAppId, modpack]);
    const loader =
        modrinth.loaderForType(serverType) ??
        (modpack && packLoader !== undefined ? (packLoader ?? modrinth.ANY_LOADER) : null);
    const anyLoader = loader === modrinth.ANY_LOADER;
    const version = pinnedVersion(settings.find((setting) => setting.key === VERSION_KEY)?.value);

    const installed = useMemo(
        () => modrinth.parseProjectList(projectsSetting?.value ?? ""),
        [projectsSetting?.value]
    );
    const [projects, setProjects] = useState<string[]>(installed);
    const [dependencies, setDependencies] = useState(dependenciesSetting?.value ?? "required");
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState("");
    const [results, setResults] = useState<modrinth.ModrinthProject[] | null>(null);
    /** Whether the last browse failed rather than answered. An empty list from a
     *  search that never happened is not an answer about what Modrinth has, and
     *  explaining it as one sends somebody looking for a mod that is there. */
    const [searchFailed, setSearchFailed] = useState(false);
    const [searching, setSearching] = useState(false);
    /** What is on the list, as real projects. Null until the first read answers. */
    const [onList, setOnList] = useState<InstalledRow[] | null>(null);
    const [conflicts, setConflicts] = useState<modrinth.ModrinthConflict[]>([]);
    /** What the things on the list cannot run without, and whether this server can
     *  have it. A required dependency with no build here ends the boot rather than
     *  being skipped, so this is the difference between a warning and nine
     *  restarts - see `readRequirements`. */
    const [requires, setRequires] = useState<modrinth.ModrinthRequirement[]>([]);
    /**
     * What the server actually refused to load when it last started.
     *
     * Everything else on this screen is what Modrinth says should work. This is
     * the only thing here that knows what happened when it was tried - and the
     * failure it reports is the quietest one a server has: the jar is there, the
     * list says installed, the server starts, and the thing it was installed for
     * is not in the game.
     */
    const [refused, setRefused] = useState<RefusedPlugin[]>([]);
    const [error, setError] = useState<string | null>(null);
    /** What the last save did to the heap: more mods can mean more memory. */
    const [memoryNote, setMemoryNote] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmElement] = useConfirm();

    // What this server runs, which every kept reading below belongs to.
    const subject = `${installedAppId}:${loader ?? ""}:${version}`;
    // The last reading of this exact list paints before the request leaves; the
    // answer this visit gets replaces only what moved.
    useKeptSnapshot<ModListReading>(modListKey(subject, projects), KEPT_MODS_MS, (kept) => {
        setOnList(kept.value.projects);
        setConflicts(kept.value.conflicts);
        setRequires(kept.value.requires);
        setRefused(kept.value.refused);
    });

    const categories = useMemo(
        () => (loader ? modrinth.categoriesForLoader(loader) : []),
        [loader]
    );
    const changed =
        modrinth.formatProjectList(projects) !== modrinth.formatProjectList(installed) ||
        dependencies !== (dependenciesSetting?.value ?? "required");

    /**
     * Requirements this server cannot satisfy, which is a stop rather than a
     * warning.
     *
     * The image ends the boot on a required dependency it cannot resolve - it does
     * not skip the mod and carry on - so a list with one of these on it is not a
     * server missing a feature, it is a server that restarts until something stops
     * it. That is not a thing to let somebody save and find out about from a log.
     */
    const blocking = requires.filter((need) => !need.available);

    /** Everything the server has to be described by, on every request: what it
     *  runs, what release it is on, and what it is already carrying. */
    const serverQuery = useCallback(
        (extra: Record<string, string>) =>
            new URLSearchParams({
                loader: loader ?? "",
                ...(version ? { version } : {}),
                ...extra
            }).toString(),
        [loader, version]
    );

    const browse = useCallback(
        async (term: string, tag: string, signal?: AbortSignal) => {
            if (!loader) {
                setResults(null);
                return;
            }
            setSearching(true);
            try {
                const response = await fetch(
                    `/api/apps/installed/${installedAppId}/minecraft/modrinth?${serverQuery({ query: term.trim(), category: tag })}`,
                    { cache: "no-store", signal }
                );
                const data = (await response.json()) as {
                    projects?: modrinth.ModrinthProject[];
                    error?: string;
                };
                if (!response.ok) {
                    setResults([]);
                    setSearchFailed(true);
                    setError(data.error ?? t("mods.searchFailed"));
                    return;
                }
                const found = data.projects ?? [];
                setResults((current) =>
                    current === null ? found : mergeUnchanged(current, found)
                );
                setSearchFailed(false);
                setError(null);
                if (term.trim() === "") writeSnapshot(modBrowseKey(subject, term, tag), found);
            } catch {
                // Superseded by a newer search, or the screen was left: neither
                // is a failure to show.
                if (signal?.aborted) return;
                // Resolved to a state rather than left on the skeletons: a browse
                // that never came back is a thing to retry, and a page loading for
                // ever says nothing about what to do.
                setResults([]);
                setSearchFailed(true);
                setError(t("mods.unreachable"));
            } finally {
                if (!signal?.aborted) setSearching(false);
            }
        },
        [installedAppId, loader, serverQuery, subject]
    );

    /**
     * What the list actually holds, and what any two of them say about each other.
     *
     * Read against what is on screen rather than against what is deployed, so a
     * project added a moment ago is checked before the restart that would install
     * it - which is the only moment at which finding out is worth anything.
     */
    const readList = useCallback(
        async (entries: readonly string[], signal: AbortSignal) => {
            if (!loader || entries.length === 0) {
                setOnList([]);
                setConflicts([]);
                setRequires([]);
                return;
            }
            // The list still renders from what is on screen when the read fails;
            // only the titles and the warnings are missing, and the next edit asks
            // again. Left on its skeletons, it could never be edited at all.
            const unread = () => setOnList(entries.map(unreadRow));
            try {
                const response = await fetch(
                    `/api/apps/installed/${installedAppId}/minecraft/modrinth?${serverQuery({ installed: entries.join(",") })}`,
                    { cache: "no-store", signal }
                );
                if (!response.ok) return unread();
                const data = (await response.json()) as {
                    projects?: InstalledRow[];
                    conflicts?: modrinth.ModrinthConflict[];
                    requires?: modrinth.ModrinthRequirement[];
                    refused?: RefusedPlugin[];
                };
                const reading: ModListReading = {
                    projects: data.projects ?? [],
                    conflicts: data.conflicts ?? [],
                    requires: data.requires ?? [],
                    refused: data.refused ?? []
                };
                // Only what differs becomes a new reference, so a list that did not
                // change since the kept reading does not redraw.
                setOnList((current) => mergeUnchanged(current, reading.projects));
                setConflicts((current) => mergeUnchanged(current, reading.conflicts));
                setRequires((current) => mergeUnchanged(current, reading.requires));
                setRefused((current) => mergeUnchanged(current, reading.refused));
                dropSnapshots(`server-mods:${subject}:`);
                writeSnapshot(modListKey(subject, entries), reading);
            } catch {
                if (!signal.aborted) unread();
            }
        },
        [installedAppId, loader, serverQuery, subject]
    );

    // Browse as it is typed, but not on every keystroke. With nothing typed this
    // is the popular list for the chosen shelf, which is what a marketplace opens
    // on rather than an empty page asking to be searched. A search that has been
    // overtaken, or whose screen was left, is canceled rather than left running.
    useEffect(() => {
        const abort = new AbortController();
        // The last answer to this same browse is shown at once, and the shelf a
        // tab opens on is asked for without waiting out a debounce nobody typed.
        const kept = readSnapshot<modrinth.ModrinthProject[]>(
            modBrowseKey(subject, query, category),
            KEPT_MODS_MS
        );
        if (kept) {
            setResults(kept.value);
            setSearchFailed(false);
        }
        const timer = setTimeout(
            () => void browse(query, category, abort.signal),
            query.trim() === "" ? 0 : SEARCH_DEBOUNCE_MS
        );
        return () => {
            clearTimeout(timer);
            abort.abort();
        };
    }, [query, category, browse, subject]);

    useEffect(() => {
        const abort = new AbortController();
        void readList(projects, abort.signal);
        return () => abort.abort();
    }, [projects, readList]);

    /**
     * Taking a project off the list.
     *
     * Asked about first because nothing here puts it back: the row goes on one
     * click, and what is lost with it is the build it was pinned to and the search
     * that found it in the first place.
     */
    async function removeProject(entry: string, title: string): Promise<void> {
        if (
            !(await confirm({
                title: t("mods.removeTitle", { name: title }),
                description: t("mods.itComesOffTheList"),
                confirmLabel: t("mods.remove"),
                danger: true
            }))
        ) {
            return;
        }
        setProjects((current) => current.filter((item) => item !== entry));
    }

    async function save(): Promise<void> {
        setError(null);
        setMemoryNote(null);
        const warning =
            playersOnline > 0
                ? t("mods.playersWillDrop", { count: playersOnline })
                : t("mods.restartsToInstall");
        if (
            !(await confirm({
                title: t("mods.restartToApplyTheChanges"),
                description: warning,
                confirmLabel: t("mods.saveAndRestart")
            }))
        ) {
            return;
        }
        startTransition(async () => {
            const result = await updateServerSettingsAction(installedAppId, [
                { key: PROJECTS_KEY, value: modrinth.formatProjectList(projects) },
                { key: DEPENDENCIES_KEY, value: dependencies }
            ]);
            if (result.error) {
                setError(result.error);
                return;
            }
            setMemoryNote(
                result.memory
                    ? (schemaText(memoryChangeSentence(result.memory, true)) ?? null)
                    : null
            );
            onSaved();
        });
    }

    if (!loader && modpack) {
        return (
            <Card>
                <CardBody className="flex flex-col gap-2 py-6">
                    {[0, 1, 2].map((row) => (
                        <Skeleton key={row} className="h-16 w-full" />
                    ))}
                </CardBody>
            </Card>
        );
    }

    if (!loader) {
        return (
            <Card>
                <CardBody className="flex flex-col gap-2 py-8 text-center">
                    <p className="text-sm">
                        {serverType
                            ? t("mods.cannotLoad", { software: serverType.toLowerCase() })
                            : t("mods.bedrockServersDoNotLoad")}
                    </p>
                    {serverType && (
                        <p className="text-sm text-muted-foreground">
                            {t("mods.changeTheServerSoftwareUnder")}
                        </p>
                    )}
                </CardBody>
            </Card>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            {error && <p className="text-sm text-danger">{error}</p>}
            {memoryNote && <p className="text-sm text-muted-foreground">{memoryNote}</p>}
            {anyLoader && (
                <p className="text-sm text-muted-foreground">{t("mods.packLoaderUnknown")}</p>
            )}

            <InstalledList
                installedAppId={installedAppId}
                applicationId={applicationId}
                entries={projects}
                projects={onList}
                polarisMods={polarisMods}
                polarisModsInstalled={polarisModsInstalled}
                conflicts={conflicts}
                requires={requires}
                refused={refused}
                onAddNeeded={(slugs) =>
                    setProjects((current) => [
                        ...current,
                        ...slugs
                            .filter(
                                (slug) =>
                                    !current.some((entry) => modrinth.projectSlug(entry) === slug)
                            )
                            .map((slug) => `${slug}?`)
                    ])
                }
                version={version}
                dependencies={dependencies}
                dependencyOptions={
                    dependenciesSetting?.options ?? [
                        { value: "required", label: t("mods.requiredOnly") }
                    ]
                }
                onDependencies={setDependencies}
                onRemove={(entry, title) => void removeProject(entry, title)}
                onRepin={(entry, build) =>
                    setProjects((current) =>
                        current.map((item) =>
                            item === entry ? modrinth.repinEntry(item, build) : item
                        )
                    )
                }
            />

            {!anyLoader && (
                <MinecraftClientMods
                    installedAppId={installedAppId}
                    loader={loader}
                    version={version}
                    entries={clientMods}
                    serverEntries={projects}
                    packCommands={packCommands}
                />
            )}

            <Card>
                <CardBody className="flex flex-col gap-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <div className="relative flex-1">
                            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                className="ps-9"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={
                                    anyLoader
                                        ? t("mods.searchPlaceholderAnyLoader")
                                        : t("mods.searchPlaceholder", { loader })
                                }
                                aria-label={t("mods.searchModrinth")}
                            />
                        </div>
                        {searching && (
                            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                        )}
                    </div>

                    {/* Shelves rather than a blank search box. Somebody who knows
                        what they want types it; everybody else is here to find out
                        what there is. */}
                    <ScrollRow className="no-scrollbar flex items-center gap-1">
                        {categories.map((entry) => (
                            <button
                                key={entry.value || "all"}
                                type="button"
                                onClick={() => setCategory(entry.value)}
                                className={cn(
                                    "whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                                    category === entry.value
                                        ? "bg-primary text-primary-foreground"
                                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                )}
                            >
                                {t(entry.label)}
                            </button>
                        ))}
                    </ScrollRow>

                    <p className="text-xs text-muted-foreground">
                        {anyLoader
                            ? version
                                ? t("mods.onlyForAnyLoader", { version })
                                : t("mods.onlyForAnyLoaderLatest")
                            : version
                              ? t("mods.onlyFor", { loader, version })
                              : t("mods.onlyForLatest", { loader })}
                    </p>

                    {results === null ? (
                        <div className="flex flex-col gap-2">
                            {[0, 1, 2].map((row) => (
                                <Skeleton key={row} className="h-16 w-full" />
                            ))}
                        </div>
                    ) : searchFailed ? (
                        <div className="flex flex-col items-center gap-2 py-6 text-center">
                            <p className="text-sm text-muted-foreground">
                                {t("mods.thisIsNotWhatModrinth")}
                            </p>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => void browse(query, category)}
                            >
                                <RotateCw className="size-4" />
                                {t("mods.tryAgain")}
                            </Button>
                        </div>
                    ) : results.length === 0 ? (
                        // A plugin server is told none of this: Modrinth files a
                        // plugin as server-side by definition, nothing is filtered
                        // out of a plugin search for having a client side, and a
                        // shader was never going to be in these results anyway.
                        <p className="py-6 text-center text-sm text-muted-foreground">
                            {query.trim()
                                ? t("mods.noMatch", { query: query.trim() })
                                : anyLoader
                                  ? t("mods.nothingForAnyLoader")
                                  : version
                                    ? t("mods.nothingForVersion", { loader, version })
                                    : t("mods.nothingFor", { loader })}
                            {!modrinth.isPluginLoader(loader) && ` ${t("mods.serverSideOnly")}`}
                        </p>
                    ) : (
                        <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                            {results.map((project) => (
                                <ProjectCard
                                    key={project.slug}
                                    installedAppId={installedAppId}
                                    project={project}
                                    added={projects.some(
                                        (entry) => modrinth.projectSlug(entry) === project.slug
                                    )}
                                    // Added optional, because the image treats a
                                    // project it cannot find a build for as a
                                    // reason to end the boot: one mod that only
                                    // publishes betas for this release, and the
                                    // server restarts until it is stopped for it.
                                    // Optional makes that a skipped mod instead.
                                    onAdd={() =>
                                        setProjects((current) => [...current, `${project.slug}?`])
                                    }
                                />
                            ))}
                        </ul>
                    )}
                </CardBody>
            </Card>

            {/* Stuck to the bottom of the view rather than sitting at the end of
                the page. What is between the list and this button is the whole of
                Modrinth, so somebody who added a mod scrolled a catalog past the
                only control that applies it - and the change sat there unsaved,
                looking installed. A fixed position further up would have the same
                problem at a different scroll depth; being always on screen is the
                only answer that holds however long the page gets. */}
            <FloatingSaveBar
                status={
                    // What is wrong outranks what would happen, because one of
                    // them stops the other from happening at all.
                    blocking.length > 0 ? (
                        <span className="text-danger">
                            {t("mods.blocking", {
                                name: blocking[0]?.slug ?? "",
                                needs: blocking[0]?.needsTitle ?? ""
                            })}
                        </span>
                    ) : changed ? (
                        t("mods.changesApplyOnTheNext")
                    ) : (
                        t("mods.nothingToApply")
                    )
                }
            >
                <Button
                    onClick={() => void save()}
                    disabled={pending || !changed || blocking.length > 0}
                    title={
                        blocking.length > 0
                            ? t("mods.cannotInstall", { name: blocking[0]?.needsTitle ?? "" })
                            : undefined
                    }
                >
                    {pending ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <RotateCw className="size-4" />
                    )}
                    {t("mods.saveAndRestart")}
                </Button>
            </FloatingSaveBar>

            {confirmElement}
        </div>
    );
}

function ProjectCard({
    installedAppId,
    project,
    added,
    onAdd
}: {
    installedAppId: string;
    project: modrinth.ModrinthProject;
    added: boolean;
    onAdd: () => void;
}) {
    const t = useGameText("minecraft");
    const numberLocale = hostUi.displayFormat.useDisplayFormat().numberLocale;
    return (
        <li className="flex items-start gap-3 rounded-md border border-border p-3">
            <ProjectIcon installedAppId={installedAppId} project={project} />
            <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={project.title}>
                    {project.title}
                </p>
                <p className="line-clamp-2 text-xs text-muted-foreground">{project.description}</p>
                <p className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                        <Download className="size-3" />
                        {project.downloads.toLocaleString(numberLocale)}
                    </span>
                    {project.author && (
                        <span className="truncate">
                            {t("mods.byAuthor", { name: project.author })}
                        </span>
                    )}
                    {/* The page it came from, for the description, the screenshots
                        and the changelog - none of which belong in a row here, and
                        all of which are what somebody checks before installing. */}
                    <a
                        href={`https://modrinth.com/project/${project.slug}`}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="ms-auto flex items-center gap-1 hover:text-foreground"
                        title={t("mods.openOnModrinth", { name: project.title })}
                    >
                        <ExternalLink className="size-3" />
                    </a>
                </p>
            </div>
            <Button
                size="sm"
                variant={added ? "ghost" : "secondary"}
                disabled={added}
                onClick={onAdd}
            >
                <Plus className="size-4" />
                {added ? t("mods.added") : t("mods.add")}
            </Button>
        </li>
    );
}

/**
 * What this server is carrying, and everything wrong with it.
 *
 * Drawn from what is on screen rather than from what is deployed, so the warnings
 * are about the list that is about to be applied. Three of them are worth the
 * space: a project Modrinth has never heard of, which installs nothing; one with
 * no build for the release the server is on, which is the commonest way a server
 * comes up without its plugins; and two that their own publishers say cannot both
 * be there.
 */
/** An installed entry as this screen reads it back: what Modrinth knows, plus what
 *  the entry is pinned to and the newer build it could move to. */
interface InstalledRow extends modrinth.InstalledProject {
    readonly pinned?: string | null;
    readonly newest?: string | null;
}

/** An entry drawn as itself, for when Modrinth could not be asked about it. Nothing
 *  is claimed about it either way, so it carries no warning. */
function unreadRow(entry: string): InstalledRow {
    const slug = modrinth.projectSlug(entry) ?? entry;
    return {
        entry,
        slug,
        title: slug,
        description: "",
        downloads: 0,
        categories: [],
        iconUrl: null,
        author: null,
        clientOnly: false,
        serverOnly: false,
        clientOptional: false,
        known: true,
        fitsVersion: null,
        fitsLoader: true
    };
}

function InstalledList({
    installedAppId,
    applicationId,
    entries,
    projects,
    conflicts,
    requires,
    refused,
    onAddNeeded,
    onRepin,
    version,
    dependencies,
    dependencyOptions,
    onDependencies,
    onRemove,
    polarisMods,
    polarisModsInstalled
}: {
    installedAppId: string;
    applicationId: string | null;
    entries: readonly string[];
    projects: InstalledRow[] | null;
    polarisMods: ReactNode;
    polarisModsInstalled: boolean;
    conflicts: readonly modrinth.ModrinthConflict[];
    /** What the things on the list cannot run without - see `readRequirements`. */
    requires: readonly modrinth.ModrinthRequirement[];
    /** What the server would not load, in its own words - see `plugin-load`. */
    refused: readonly RefusedPlugin[];
    /** Put the dependencies on the list too. Offered rather than done silently: a
     *  list that grew by itself is a list nobody can account for later. */
    onAddNeeded: (slugs: readonly string[]) => void;
    /** Move a pinned entry onto a newer build. */
    onRepin: (entry: string, build: string) => void;
    version: string;
    dependencies: string;
    dependencyOptions: ReadonlyArray<{ value: string; label: string }>;
    onDependencies: (value: string) => void;
    onRemove: (entry: string, title: string) => void;
}) {
    const t = useGameText("minecraft");
    const conflictsFor = (slug: string): string[] =>
        conflicts
            .filter((entry) => entry.slug === slug || entry.withSlug === slug)
            .map((entry) => (entry.slug === slug ? entry.withSlug : entry.slug));

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <p className="text-sm font-medium">
                            {t("mods.installed")}{" "}
                            <span className="text-muted-foreground">{entries.length || ""}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {t("mods.theServerInstallsTheseWhen")}
                        </p>
                        {/* Where a mod's own settings live. Every one of these
                            writes a file into `config/` the first time the server
                            boots with it, and that file is the only place most of
                            them can be changed - so the way to it belongs here,
                            beside the list that put it there, rather than in a
                            shell on the machine. */}
                        {applicationId ? (
                            <Link
                                href={`/drive?c=container:${applicationId}&p=/data/config`}
                                className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline"
                            >
                                <FolderCog className="size-3.5" />
                                {t("mods.modSettingsFiles")}
                            </Link>
                        ) : null}
                    </div>
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        {t("mods.dependencies")}
                        <div className="w-44">
                            <Select
                                value={dependencies}
                                onValueChange={onDependencies}
                                options={[...dependencyOptions]}
                                aria-label={t("mods.whichDependenciesToInstallWith")}
                            />
                        </div>
                    </label>
                </div>

                {/* Above the list rather than on a row: what the server refused
                    is the jar it named, and matching that back to an entry means
                    guessing at how a project's name became a file name. Saying it
                    plainly is worth more than putting it in the right place and
                    sometimes putting it on the wrong one. */}
                {refused.length > 0 && (
                    <div className="flex flex-col gap-1 rounded-md border border-danger-edge bg-danger-soft px-3 py-2">
                        <p className="text-sm font-medium">
                            {t("mods.refused", { count: refused.length })}
                        </p>
                        {refused.map((one) => (
                            <p key={one.jar} className="text-xs text-muted-foreground">
                                <span className="font-medium text-foreground">{one.name}</span>
                                {one.needs.length > 0
                                    ? ` ${t("mods.needsMissing", { names: one.needs.join(", ") })}`
                                    : one.why
                                      ? ` - ${one.why}`
                                      : ` - ${t("mods.noReason")}`}
                            </p>
                        ))}
                        <p className="text-xs text-muted-foreground">
                            {t("mods.itIsInstalledAndIt")}
                        </p>
                    </div>
                )}

                {polarisMods && <ul className="flex flex-col gap-2 empty:hidden">{polarisMods}</ul>}

                {entries.length === 0 ? (
                    polarisModsInstalled ? null : (
                        <p className="py-2 text-sm text-muted-foreground">
                            {t("mods.nothingInstalledYetBrowseBelow")}
                        </p>
                    )
                ) : projects === null ? (
                    // The names are a round trip away; the rows themselves are not.
                    <ul className="flex flex-col gap-2">
                        {entries.map((entry) => (
                            <Skeleton key={entry} className="h-14 w-full" />
                        ))}
                    </ul>
                ) : (
                    <ul className="flex flex-col gap-2">
                        {projects.map((project) => {
                            const clashes = conflictsFor(project.slug);
                            // Both ends of the same answer: what this row still
                            // needs, and what would break if it were taken off.
                            const needs = modrinth.neededBy(requires, project.slug);
                            const neededFor = modrinth.requiredBy(requires, project.slug);
                            return (
                                <li
                                    key={project.entry}
                                    className="flex items-start gap-3 rounded-md border border-border p-2"
                                >
                                    <ProjectIcon
                                        installedAppId={installedAppId}
                                        project={project}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <p
                                            className="truncate text-sm font-medium"
                                            title={project.title}
                                        >
                                            {project.title}
                                        </p>
                                        {project.description && (
                                            <p className="line-clamp-1 text-xs text-muted-foreground">
                                                {project.description}
                                            </p>
                                        )}
                                        <div className="mt-1 flex flex-wrap items-center gap-1">
                                            {!project.known && (
                                                <Badge
                                                    variant="warning"
                                                    title={t("mods.modrinthHasNoProjectBy")}
                                                >
                                                    <TriangleAlert className="size-3" />{" "}
                                                    {t("mods.notOnModrinth")}
                                                </Badge>
                                            )}
                                            {project.known && !project.fitsLoader && (
                                                <Badge variant="warning">
                                                    {t("mods.noBuildForThisSoftware")}
                                                </Badge>
                                            )}
                                            {project.known && project.fitsVersion === false && (
                                                <Badge variant="warning">
                                                    {t("mods.noBuildFor", {
                                                        version: version ?? ""
                                                    })}
                                                </Badge>
                                            )}
                                            {/* Only ever on an entry nailed to a
                                                build. One that follows the newest
                                                updates itself every boot and is
                                                never behind. */}
                                            {project.newest && (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        onRepin(
                                                            project.entry,
                                                            project.newest as string
                                                        )
                                                    }
                                                    title={t("mods.pinned", {
                                                        pinned: project.pinned ?? "",
                                                        newest: project.newest
                                                    })}
                                                >
                                                    <Badge variant="primary">
                                                        <ArrowUpCircle className="size-3" />{" "}
                                                        {t("mods.available", {
                                                            version: project.newest
                                                        })}
                                                    </Badge>
                                                </button>
                                            )}
                                            {clashes.length > 0 && (
                                                <Badge
                                                    variant="danger"
                                                    title={t("mods.clashTitle", {
                                                        names: clashes.join(", ")
                                                    })}
                                                >
                                                    <TriangleAlert className="size-3" />{" "}
                                                    {t("mods.clashesWith", {
                                                        names: clashes.join(", ")
                                                    })}
                                                </Badge>
                                            )}
                                            {/* Why this row is here, when it is here
                                                for something other than itself. The
                                                first thing anybody does with a mod
                                                they do not remember choosing is take
                                                it off. */}
                                            {neededFor.length > 0 && (
                                                <Badge
                                                    variant="neutral"
                                                    title={t("mods.neededForTitle", {
                                                        names: neededFor.join(", ")
                                                    })}
                                                >
                                                    {t("mods.neededBy", {
                                                        names: neededFor.join(", ")
                                                    })}
                                                </Badge>
                                            )}
                                            {/* What it needs and has not got. The
                                                one that cannot be had at all is a
                                                different thing from the one that is
                                                simply not on the list yet: the first
                                                ends the boot, the second is a press
                                                away. */}
                                            {needs.map((need) =>
                                                need.available ? (
                                                    <button
                                                        key={need.needs}
                                                        type="button"
                                                        onClick={() => onAddNeeded([need.needs])}
                                                        title={t("mods.needsAdd", {
                                                            name: project.title,
                                                            needs: need.needsTitle
                                                        })}
                                                    >
                                                        <Badge variant="primary">
                                                            <Plus className="size-3" />{" "}
                                                            {t("mods.needs", {
                                                                name: need.needsTitle
                                                            })}
                                                        </Badge>
                                                    </button>
                                                ) : (
                                                    <Badge
                                                        key={need.needs}
                                                        variant="danger"
                                                        title={t("mods.needsNoBuildTitle", {
                                                            needs: need.needsTitle,
                                                            name: project.title
                                                        })}
                                                    >
                                                        <TriangleAlert className="size-3" />{" "}
                                                        {t("mods.needsNoBuild", {
                                                            name: need.needsTitle
                                                        })}
                                                    </Badge>
                                                )
                                            )}
                                        </div>
                                    </div>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("mods.removeNamed", { name: project.title })}
                                        title={t("mods.removeNamed", { name: project.title })}
                                        className="text-danger hover:text-danger"
                                        onClick={() => onRemove(project.entry, project.title)}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}
