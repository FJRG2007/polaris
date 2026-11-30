"use client";

/**
 * The mods the players install, and the one line that installs them.
 *
 * A modded server is only half an install. Everything on its own list that draws
 * anything has to be in each player's `mods` folder too, at the same build - and
 * on top of that there are the mods that only ever run in the player's game: a
 * minimap, a world map, a HUD. Those cannot go on the server's list at all,
 * because the image would try to load them and the boot would end; so they are
 * kept here, and the two lists are handed out together.
 *
 * The screen before this one shows the server's list. This one is about the
 * people who join it: the server's mods they need too, which are shown here and
 * changed there, what they need that the server does not run, and the command
 * that puts all of it into their game and keeps it in step afterwards. Nothing
 * here restarts anything: the server does not load the players' own list.
 */

import { CopyButton } from "@polaris/ui";
import { useGameText } from "../game-text";
import { hostUi } from "@polaris/app-host/client";
import { ProjectIcon } from "./minecraft-project-icon";
import * as modrinth from "../../lib/minecraft/modrinth";
import { updateClientModsAction } from "./minecraft-actions";
import type { PackEntry } from "../../lib/minecraft/client-pack";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Card, CardBody, Input, Skeleton } from "@polaris/ui";
import { Download, ExternalLink, Loader2, Plus, Search, Trash2 } from "lucide-react";

const SEARCH_DEBOUNCE_MS = 400;

const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;

/** How old a kept answer from Modrinth may be and still paint first on a revisit. */
const KEPT_CLIENT_MS = 24 * 3_600_000;

/** Where the answer for one list is kept. Keyed by the list itself: an answer for
 *  another list is not this one. */
function rowsKey(subject: string, wanted: readonly string[]): string {
    return `client-mods:${subject}:${wanted.join(",")}`;
}

/** Where the pack for one pair of lists is kept. */
function packKey(subject: string, player: readonly string[], server: readonly string[]): string {
    return `client-pack:${subject}:${player.join(",")}|${server.join(",")}`;
}

/** What each command is for, in the order somebody scans for their own machine.
 *  The names are the systems' own, the same in every language. */
const SYSTEMS = [
    { key: "windows", label: "Windows" }, // i18n-ignore: a product name
    { key: "mac", label: "macOS" }, // i18n-ignore: a product name
    { key: "linux", label: "Linux" } // i18n-ignore: a product name
] as const;

export function MinecraftClientMods({
    installedAppId,
    loader,
    version,
    entries,
    serverEntries,
    packCommands
}: {
    installedAppId: string;
    loader: string | null;
    /** The release the server is pinned to, or empty for one that follows the
     *  newest - in which case nothing can be filtered by release. */
    version: string;
    entries: readonly string[];
    /** The server's list as the screen above holds it. */
    serverEntries: readonly string[];
    packCommands: Readonly<Record<"windows" | "mac" | "linux", string>> | null;
}) {
    const t = useGameText("minecraft");
    const numberLocale = hostUi.displayFormat.useDisplayFormat().numberLocale;
    const [list, setList] = useState<string[]>([...entries]);
    const [rows, setRows] = useState<modrinth.InstalledProject[] | null>(null);
    const [query, setQuery] = useState("");
    const [pack, setPack] = useState<PackEntry[] | "unread" | null>(null);
    /** The server's mods a player is not handed, so their absence is explained. */
    const [serverOnly, setServerOnly] = useState<{ key: string; title: string }[]>([]);
    const [results, setResults] = useState<modrinth.ModrinthProject[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Saves still on their way, for the indicator. */
    const [saving, setSaving] = useState(0);
    /** What the server holds, so a save that fails puts the list back to it. */
    const saved = useRef<string[]>([...entries]);
    // What this tab last read for these same lists paints first, so a revisit is
    // not a skeleton while Modrinth is asked again; the reads replace what moved.
    const subject = `${installedAppId}:${loader ?? ""}:${version}`;
    useKeptSnapshot<modrinth.InstalledProject[]>(rowsKey(subject, list), KEPT_CLIENT_MS, (kept) =>
        setRows((current) => current ?? kept.value)
    );
    /** Whether the pack has been answered, after which the kept copy has no say. */
    const packHeard = useRef(false);
    useKeptSnapshot<{ pack: PackEntry[]; serverOnly: { key: string; title: string }[] }>(
        packKey(subject, list, serverEntries),
        KEPT_CLIENT_MS,
        (kept) => {
            if (packHeard.current) return;
            setPack(kept.value.pack);
            setServerOnly(kept.value.serverOnly);
        }
    );
    /** Saves in the order they were made, so an earlier one cannot land last. */
    const queue = useRef<Promise<void>>(Promise.resolve());
    /** Bumped by a save that fails, so the saves queued on top of it are dropped
     *  rather than keeping the change the screen just took back. */
    const epoch = useRef(0);

    const query_ = useCallback(
        (extra: Record<string, string>) =>
            new URLSearchParams({
                loader: loader ?? "",
                ...(version ? { version } : {}),
                ...extra
            }).toString(),
        [loader, version]
    );

    /** What is on this list, as the projects they are rather than as slugs. */
    const readList = useCallback(
        async (wanted: readonly string[], signal: AbortSignal) => {
            if (!loader || wanted.length === 0) {
                setRows([]);
                return;
            }
            try {
                const response = await fetch(
                    `/api/apps/installed/${installedAppId}/minecraft/modrinth?${query_({ installed: wanted.join(",") })}`,
                    { cache: "no-store", signal }
                );
                if (!response.ok) throw new Error("unread");
                const data = (await response.json()) as { projects?: modrinth.InstalledProject[] };
                const projects = data.projects ?? [];
                setRows((current) =>
                    current === null ? projects : mergeUnchanged(current, projects)
                );
                writeSnapshot(rowsKey(subject, wanted), projects);
            } catch {
                if (signal.aborted) return;
                // Drawn as themselves rather than left on skeletons: the list is
                // still editable when Modrinth cannot be reached.
                setRows(
                    wanted.map((entry) => ({
                        entry,
                        slug: modrinth.projectSlug(entry) ?? entry,
                        title: modrinth.projectSlug(entry) ?? entry,
                        description: "",
                        downloads: 0,
                        categories: [],
                        iconUrl: null,
                        author: null,
                        clientOnly: true,
                        serverOnly: false,
                        clientOptional: false,
                        known: true,
                        fitsVersion: null,
                        fitsLoader: true
                    }))
                );
            }
        },
        [installedAppId, loader, subject, query_]
    );

    /** Everything the install command hands out for these two lists, read from
     *  the same place the command reads it. */
    const readPack = useCallback(
        async (player: readonly string[], server: readonly string[], signal: AbortSignal) => {
            if (!loader) return;
            try {
                const response = await fetch(
                    `/api/apps/installed/${installedAppId}/minecraft/modrinth?${query_({ pack: "1", server: server.join(","), player: player.join(",") })}`,
                    { cache: "no-store", signal }
                );
                if (!response.ok) throw new Error("unread");
                const data = (await response.json()) as {
                    pack?: PackEntry[];
                    serverOnly?: { key: string; title: string }[];
                };
                const answer = { pack: data.pack ?? [], serverOnly: data.serverOnly ?? [] };
                packHeard.current = true;
                setPack(answer.pack);
                setServerOnly(answer.serverOnly);
                writeSnapshot(packKey(subject, player, server), answer);
            } catch {
                if (signal.aborted) return;
                packHeard.current = true;
                setPack("unread");
            }
        },
        [installedAppId, loader, subject, query_]
    );

    /**
     * The search, over what a player can install rather than what a server can run.
     *
     * The other screen's search asks for the mods with a server side, which is
     * exactly the set this one is not about: a minimap has none, and is missing
     * from every result there. Here the filter is the client side instead.
     */
    const browse = useCallback(
        async (term: string, signal: AbortSignal) => {
            if (!loader) {
                setResults(null);
                return;
            }
            setSearching(true);
            try {
                const response = await fetch(
                    `/api/apps/installed/${installedAppId}/minecraft/modrinth?${query_({ query: term.trim(), side: "player" })}`,
                    { cache: "no-store", signal }
                );
                const data = (await response.json()) as { projects?: modrinth.ModrinthProject[] };
                setResults(response.ok ? (data.projects ?? []) : []);
            } catch {
                if (!signal.aborted) setResults([]);
            } finally {
                if (!signal.aborted) setSearching(false);
            }
        },
        [installedAppId, loader, query_]
    );

    useEffect(() => {
        const abort = new AbortController();
        void readList(list, abort.signal);
        return () => abort.abort();
    }, [list, readList]);

    useEffect(() => {
        const abort = new AbortController();
        void readPack(list, serverEntries, abort.signal);
        return () => abort.abort();
    }, [list, serverEntries, readPack]);

    useEffect(() => {
        const abort = new AbortController();
        const timer = setTimeout(() => void browse(query, abort.signal), SEARCH_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            abort.abort();
        };
    }, [query, browse]);

    /**
     * Change the list, and keep the change.
     *
     * Saved as it is made. It restarts nothing, so there was never anything to
     * confirm - and a Save button up in the corner of the card, away from the
     * search where Add is pressed, was a change that stayed on screen, looked
     * done, and was lost the moment the page reloaded under it.
     */
    function change(next: string[]): void {
        if (next.join(",") === list.join(",")) return;
        setError(null);
        setList(next);
        setSaving((count) => count + 1);
        const mine = epoch.current;
        queue.current = queue.current
            .then(async () => {
                if (mine !== epoch.current) return;
                const result = await updateClientModsAction(installedAppId, next).catch(() => ({
                    error: t("clientMods.couldNotSaveTheList")
                }));
                if (result.error) {
                    epoch.current += 1;
                    setError(result.error);
                    setList(saved.current);
                } else {
                    saved.current = next;
                }
            })
            .finally(() => setSaving((count) => count - 1));
    }

    const fromServer = Array.isArray(pack) ? pack.filter((mod) => mod.where === "server") : [];

    if (!loader || modrinth.isPluginLoader(loader)) return null;

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-medium">
                            {t("clientMods.whatThePlayersInstall")}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                            {t("clientMods.everythingAPlayerNeedsIn")}
                        </p>
                    </div>
                    {saving > 0 && (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Loader2 className="size-3.5 animate-spin" />
                            {t("clientMods.saving")}
                        </span>
                    )}
                </div>

                {error && <p className="text-sm text-danger">{error}</p>}

                <div className="flex flex-col gap-2">
                    <div>
                        <h4 className="text-xs font-medium">{t("clientMods.fromTheServer")}</h4>
                        <p className="text-xs text-muted-foreground">
                            {t("clientMods.theseRunOnBothSides")}
                        </p>
                    </div>
                    {pack === null ? (
                        <Skeleton className="h-12 w-full" />
                    ) : pack === "unread" ? (
                        <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                            {t("clientMods.modrinthCouldNotBeReached")}
                        </p>
                    ) : fromServer.length === 0 ? (
                        <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                            {t("clientMods.noneOfTheServerS")}
                        </p>
                    ) : (
                        <ul className="flex flex-col gap-2">
                            {fromServer.map((project) => (
                                <li
                                    key={project.key}
                                    className="flex items-center gap-3 rounded-md border border-border p-2"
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
                                        <p className="truncate text-xs text-muted-foreground">
                                            {project.neededBy.length > 0
                                                ? t("clientMods.neededBy", {
                                                      names: project.neededBy.join(", ")
                                                  })
                                                : project.description}
                                        </p>
                                    </div>
                                    <a
                                        href={`https://modrinth.com/project/${encodeURIComponent(project.key)}`}
                                        target="_blank"
                                        rel="noreferrer noopener"
                                        className="text-muted-foreground hover:text-foreground"
                                        title={t("clientMods.openNamed", { name: project.title })}
                                    >
                                        <ExternalLink className="size-3.5" />
                                    </a>
                                </li>
                            ))}
                        </ul>
                    )}
                    {Array.isArray(pack) && serverOnly.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                            {t("clientMods.serverOnly", {
                                names: serverOnly.map((mod) => mod.title).join(", ")
                            })}
                        </p>
                    )}
                </div>

                <div>
                    <h4 className="text-xs font-medium">{t("clientMods.onlyInTheGame")}</h4>
                    <p className="text-xs text-muted-foreground">
                        {t("clientMods.aMinimapAWorldMap")}
                    </p>
                </div>

                {rows === null ? (
                    <Skeleton className="h-12 w-full" />
                ) : rows.length === 0 ? (
                    <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                        {t("clientMods.nothingYetWhatYouAdd")}
                    </p>
                ) : (
                    <ul className="flex flex-col gap-2">
                        {rows.map((project) => (
                            <li
                                key={project.entry}
                                className="flex items-center gap-3 rounded-md border border-border p-2"
                            >
                                <ProjectIcon installedAppId={installedAppId} project={project} />
                                <div className="min-w-0 flex-1">
                                    <p
                                        className="truncate text-sm font-medium"
                                        title={project.title}
                                    >
                                        {project.title}
                                    </p>
                                    <p className="truncate text-xs text-muted-foreground">
                                        {project.description}
                                    </p>
                                </div>
                                {project.fitsVersion === false && version && (
                                    <Badge variant="warning">
                                        {t("clientMods.noBuildFor", { version })}
                                    </Badge>
                                )}
                                <a
                                    href={`https://modrinth.com/project/${project.slug}`}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="text-muted-foreground hover:text-foreground"
                                    title={t("clientMods.openNamed", { name: project.title })}
                                >
                                    <ExternalLink className="size-3.5" />
                                </a>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("clientMods.removeNamed", {
                                        name: project.title
                                    })}
                                    onClick={() =>
                                        change(list.filter((item) => item !== project.entry))
                                    }
                                >
                                    <Trash2 className="size-4" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}

                <div className="relative">
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        className="ps-9"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("clientMods.searchModsThePlayersInstall")}
                        aria-label={t("clientMods.searchModrinthForAClient")}
                    />
                    {searching && (
                        <Loader2 className="absolute end-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                    )}
                </div>

                {results !== null && results.length > 0 && (
                    <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                        {results.slice(0, 10).map((project) => {
                            const added = list.some(
                                (entry) => modrinth.projectSlug(entry) === project.slug
                            );
                            return (
                                <li
                                    key={project.slug}
                                    className="flex items-start gap-3 rounded-md border border-border p-3"
                                >
                                    <ProjectIcon
                                        installedAppId={installedAppId}
                                        project={project}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-medium">
                                            {project.title}
                                        </p>
                                        <p className="line-clamp-2 text-xs text-muted-foreground">
                                            {project.description}
                                        </p>
                                        <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                                            <Download className="size-3" />
                                            {project.downloads.toLocaleString(numberLocale)}
                                        </p>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant={added ? "ghost" : "secondary"}
                                        disabled={added}
                                        onClick={() => change([...list, project.slug])}
                                    >
                                        <Plus className="size-4" />
                                        {added ? t("clientMods.added") : t("clientMods.add")}
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}

                {packCommands && (
                    <div className="flex flex-col gap-2 border-t border-border pt-4">
                        <div>
                            <h3 className="text-sm font-medium">
                                {t("clientMods.sendThisToThePlayers")}
                            </h3>
                            <p className="text-xs text-muted-foreground">
                                {Array.isArray(pack)
                                    ? t("clientMods.oneLineCount", { count: pack.length })
                                    : t("clientMods.oneLine")}
                            </p>
                        </div>
                        {SYSTEMS.map((system) => (
                            <div key={system.key} className="flex items-center gap-2">
                                <span className="w-16 shrink-0 text-xs text-muted-foreground">
                                    {system.label}
                                </span>
                                <hostUi.jsonView.CodeLine
                                    value={packCommands[system.key]}
                                    language={system.key === "windows" ? "powershell" : "bash"}
                                    className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs"
                                />
                                <CopyButton
                                    value={packCommands[system.key]}
                                    label={t("clientMods.commandFor", { system: system.label })}
                                />
                            </div>
                        ))}
                        <p className="text-xs text-muted-foreground">
                            {t("clientMods.ownProfile")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {t("clientMods.aLauncherThatKeepsIts")}
                        </p>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}
