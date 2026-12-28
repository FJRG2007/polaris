"use client";

/**
 * The manager: every server this owner runs, what each is doing, and the way to
 * make another.
 *
 * A table rather than cards, and the same table the containers page uses, because
 * that is what these are - a handful of long-lived processes an operator scans
 * down looking for the one that is wrong.
 *
 * The table fills in two passes, because its columns cost wildly different
 * things. Where a server runs and where a player connects are Polaris' own
 * records - a few queries - while who is playing is a round trip into every
 * running container, seconds when one of them is wedged. Asking for both at once
 * meant the whole table waited on the slowest server on the page, so they are two
 * reads: the machine and the address land immediately, and only the player counts
 * hold a skeleton.
 *
 * Every verb is on the row: the icons for the two or three anybody uses, and a
 * right-click for the rest. Deleting is deliberately among them - a server whose
 * create failed has a page with nothing to render, and until now the only way to
 * be rid of one was the page that would not open.
 *
 * Searching, filtering, sorting and what somebody has starred or put away all live
 * on the client, over rows that are already here. A dozen servers is not a data
 * set, and asking the server to filter would put a round trip - and a spinner -
 * between a keystroke and a table that could have been reordered as it was typed.
 */

import { type GameId, GAMES } from "@polaris/core";
import { useGameText, useSchemaText } from "./game-text";
import Link from "next/link";
import * as list from "./list";
import { useRouter, useSearchParams } from "next/navigation";
import { GameLogo } from "../components/game-picker";
import { NewServerDialog } from "./new-server-dialog";
import { DnsLeftoversNotice } from "./dns-leftovers-notice";
import { CopyStatus, DuplicateServerDialog } from "./duplicate-parts";
import { useGamePresence } from "../components/use-game-presence";
import { requestPower } from "../components/power-request";
import type { GameServerFacts, GameServerLive } from "../lib/games-service";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useTransition,
    type ReactNode
} from "react";
import {
    deleteGameServerAction,
    installGameServersAction,
    retryDuplicateAction,
    setGameServerPrefAction
} from "./actions";
import {
    Archive,
    ArchiveRestore,
    ArrowDown,
    ArrowUp,
    ArrowUpDown,
    Copy,
    CopyPlus,
    ExternalLink,
    FolderOpen,
    Gamepad2,
    Loader2,
    Play,
    Plus,
    RefreshCw,
    RotateCcw,
    Search,
    Square,
    Star,
    Trash2,
    Users
} from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuTrigger,
    Input,
    MenuShortcut,
    PageHeader,
    Select,
    Skeleton,
    ShortcutHint,
    rowClickIntent,
    shortcutPressed,
    pollWhileVisible,
    useOptimisticValue,
    useToast
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { writeClipboardText } from "@polaris/ui/clipboard";

const { relativeTime } = hostUi.relativeTime;
const { CopyButton } = hostUi.copyButton;
const { useDisplayFormat } = hostUi.displayFormat;
const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;

/** How often the table re-reads what Polaris knows by itself - a server added,
 *  renamed or deleted somewhere else. Who is playing does not come from here: it
 *  arrives on the live stream, which pushes it as it changes. This is also the
 *  backstop if that stream cannot be held open at all. */
const POLL_MS = 20000;

/** How long a row that was just started keeps saying Starting while the live
 *  reading still has its container down from before the start. */
const SETTLE_MS = 60_000;

/** How often a list with a copy in progress re-reads it. */
const COPY_POLL_MS = 4000;

/** How old a kept reading of the table may be and still paint first on a revisit. */
const KEPT_ROWS_MS = 24 * 3_600_000;
const FACTS_KEY = "games-facts";
const LIVE_KEY = "games-live";

/**
 * A fresh answer folded into the rows on screen: a row that did not change keeps
 * its reference, and a table where nothing moved keeps the whole map, so a poll
 * that brings the same answer re-renders nothing.
 */
function foldRows<T extends { id: string }>(
    current: Map<string, T>,
    rows: readonly T[]
): Map<string, T> {
    let same = current.size === rows.length;
    const next = new Map(
        rows.map((row) => {
            const held = current.get(row.id);
            const merged = held ? mergeUnchanged(held, row) : row;
            if (merged !== held) same = false;
            return [row.id, merged];
        })
    );
    return same ? current : next;
}

export function GamesView({
    servers,
    installed,
    canCreate
}: {
    servers: list.GameServerSeed[];
    /** Whether the Game servers app is on for this owner. False means the page is
     *  an offer to turn it on rather than a list of nothing. */
    installed: boolean;
    /** Whether this viewer may make a new server. Instance-wide, unlike what they
     *  may do to the ones already in the table - being invited to help run one is
     *  not an offer to start more. */
    canCreate: boolean;
}) {
    const t = useGameText("games");
    const managerInstalled = installed;
    const router = useRouter();
    // What this tab last read paints first, so the players, versions and addresses
    // are on screen at once on a revisit; the polls below replace what moved.
    const [facts, setFacts] = useState<Map<string, GameServerFacts>>(new Map());
    const [live, setLive] = useState<Map<string, GameServerLive>>(new Map());
    // Whether this visit's own read of the facts has answered. The kept copy only
    // paints: Start and Stop act on what the server is meant to be doing, so they
    // wait on this, as they did before anything was kept.
    const [factsFresh, setFactsFresh] = useState(false);
    useKeptSnapshot<GameServerFacts[]>(FACTS_KEY, KEPT_ROWS_MS, (kept) =>
        setFacts((current) => (current.size > 0 ? current : foldRows(current, kept.value)))
    );
    useKeptSnapshot<GameServerLive[]>(LIVE_KEY, KEPT_ROWS_MS, (kept) =>
        setLive((current) => (current.size > 0 ? current : foldRows(current, kept.value)))
    );
    // Who is on each server, pushed as it changes rather than polled for. Shared
    // with every other tab on this device, and with the panels of the servers
    // themselves, so all of them agree at the same moment.
    const presence = useGamePresence();
    const [creating, setCreating] = useState(false);
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    // The server the delete dialog is asking about, and what it refused with.
    const [deleting, setDeleting] = useState<list.ServerView | null>(null);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    // Servers already deleted. They leave the table at once - tearing a container
    // down takes a moment, and a row that sits there until the next poll reads as
    // a button that did nothing.
    const [removed, setRemoved] = useState<string[]>([]);
    // The server the duplicate dialog is copying. Opened from a row, or from the
    // server's own page, which links here with `?duplicate=<id>`.
    const [duplicating, setDuplicating] = useState<{ id: string; name: string } | null>(null);
    const searchParams = useSearchParams();
    // Stars and archivings this tab has just made, laid over what the page was
    // rendered with. Starring is a click on a row's own icon and has to land on
    // the row, not a page later.
    const [prefs, setPrefs] = useState<Map<string, { favorite: boolean; archived: boolean }>>(
        new Map()
    );

    const [query, setQuery] = useState("");
    const [gameFilter, setGameFilter] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const [showArchived, setShowArchived] = useState(false);
    const [sortKey, setSortKey] = useState<list.SortKey>(null);
    const [sortDir, setSortDir] = useState<list.SortDir>("asc");

    const loadFacts = useCallback(async () => {
        if (!managerInstalled) return;
        try {
            const response = await fetch("/api/apps/games", { cache: "no-store" });
            if (!response.ok) return;
            const data = (await response.json()) as { servers?: GameServerFacts[] };
            const rows = data.servers ?? [];
            setFacts((current) => foldRows(current, rows));
            setFactsFresh(true);
            writeSnapshot(FACTS_KEY, rows);
        } catch {
            // Transient; the next poll retries.
        }
    }, [managerInstalled]);

    const loadLive = useCallback(async () => {
        if (!managerInstalled) return;
        try {
            const response = await fetch("/api/apps/games/live", { cache: "no-store" });
            if (!response.ok) return;
            const data = (await response.json()) as { servers?: GameServerLive[] };
            const rows = data.servers ?? [];
            setLive((current) => foldRows(current, rows));
            writeSnapshot(LIVE_KEY, rows);
        } catch {
            // Transient; the next poll retries.
        }
    }, [managerInstalled]);

    // Both start together and land when they land: the table is not held back to
    // the speed of the slower one.
    const reload = useCallback(async () => {
        await Promise.all([loadFacts(), loadLive()]);
    }, [loadFacts, loadLive]);

    // Whether the stream is feeding this screen, read inside the interval below
    // without making it restart every time a frame arrives.
    const streaming = useRef(false);
    streaming.current = presence.at > 0;

    useEffect(() => {
        void loadFacts();
        void loadLive();
        const timer = setInterval(() => {
            void loadFacts();
            // Who is playing comes off the stream once it is connected, and asking
            // for it again would be a command inside every container for an answer
            // already on screen. This is what keeps the table live for a browser
            // that cannot hold a stream open at all.
            if (!streaming.current) void loadLive();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [loadFacts, loadLive]);

    // A frame is newer than anything the backstop poll fetched, so it wins.
    useEffect(() => {
        if (presence.at === 0) return;
        const rows = [...presence.servers].map(([id, server]) => ({
            ...server,
            id,
            // The row prints names; the ids beside them are for the screens
            // that offer a verb against one person.
            players: server.players.map((player) => player.name)
        }));
        setLive((current) => foldRows(current, rows));
        // Kept too, since with the stream up the poll no longer asks: a revisit
        // should paint who was on a moment ago, not who was on at the first read.
        writeSnapshot(LIVE_KEY, rows);
    }, [presence]);

    const rows = useMemo<list.ServerView[]>(
        () =>
            servers
                .filter((server) => !removed.includes(server.id))
                .map((server) => ({
                    ...server,
                    ...(prefs.get(server.id) ?? {}),
                    facts: facts.get(server.id) ?? null,
                    live: live.get(server.id) ?? null
                })),
        [servers, facts, live, removed, prefs]
    );
    const playing = useMemo(
        () => rows.reduce((total, row) => total + (row.live?.online ?? 0), 0),
        [rows]
    );
    const archivedCount = useMemo(() => rows.filter((row) => row.archived).length, [rows]);
    const shelf = useMemo(
        () => rows.filter((row) => row.archived === showArchived),
        [rows, showArchived]
    );
    const visible = useMemo(
        () =>
            list.sortServers(
                list.filterServers(shelf, query, gameFilter, statusFilter),
                sortKey,
                sortDir
            ),
        [shelf, query, gameFilter, statusFilter, sortKey, sortDir]
    );
    // A server's own page sends people here to duplicate it; the dialog opens on
    // arrival and the address is put back, so a reload does not open it again.
    const askedToDuplicate = searchParams?.get("duplicate") ?? null;
    useEffect(() => {
        if (!askedToDuplicate) return;
        const server = servers.find((candidate) => candidate.id === askedToDuplicate);
        if (server?.duplicate?.allowed) setDuplicating({ id: server.id, name: server.name });
        else if (server) setError(duplicateRefusal(server));
        router.replace("/game-servers");
        // Only when the address asks; the list moving under it is not a request.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [askedToDuplicate]);

    // While a copy is being made its row is the only place that says how far it
    // has got, so the page re-reads it on a short beat until none is left.
    const copying = servers.some((server) => server.copy && server.copy.stage !== "failed");
    useEffect(() => {
        if (!copying) return;
        return pollWhileVisible(() => router.refresh(), COPY_POLL_MS);
    }, [copying, router]);

    function duplicateRefusal(server: list.GameServerSeed): string {
        return server.duplicate && !server.duplicate.allowed
            ? t(
                  server.duplicate.reason === "cannot-create"
                      ? "duplicate.cannotCreate"
                      : "duplicate.notOwner"
              )
            : t("duplicate.couldNotStart");
    }

    const filtering = query.trim().length > 0 || gameFilter !== "" || statusFilter !== "";

    function run(action: () => Promise<{ error?: string }>): void {
        setError(null);
        startTransition(async () => {
            const result = await action();
            if (result.error) {
                setError(result.error);
                return;
            }
            await reload();
            router.refresh();
        });
    }

    /** Star a server or put it away, on the row, now. The write follows; if it is
     *  refused the row goes back to what it was and says why. */
    function setPref(
        server: list.ServerView,
        patch: { favorite?: boolean; archived?: boolean }
    ): void {
        const before = { favorite: server.favorite, archived: server.archived };
        setPrefs((held) => new Map(held).set(server.id, { ...before, ...patch }));
        setError(null);
        // Not a page-wide transition: that held every button on every row disabled
        // until a whole re-render of the page came back. The row already shows the
        // change, and the action revalidates the page on its own.
        void setGameServerPrefAction(server.id, patch).then((result) => {
            if (!result.error) return;
            setPrefs((held) => new Map(held).set(server.id, before));
            setError(result.error);
        });
    }

    /** Click a sortable column: its own end first, then the other, then back to
     *  the order the page was built in. */
    function toggleSort(key: Exclude<list.SortKey, null>): void {
        const next = list.nextSort({ key: sortKey, dir: sortDir }, key);
        setSortKey(next.key);
        setSortDir(next.dir);
    }

    function onConfirmDelete(): void {
        const server = deleting;
        if (!server) return;
        setDeleteError(null);
        // The row leaves and the dialog closes at once; a refusal puts it back.
        setDeleting(null);
        setRemoved((ids) => [...ids, server.id]);
        void deleteGameServerAction(server.id)
            .catch(() => ({ error: t("list.theServerCouldNotBeDeleted", { name: server.name }) }))
            .then(async (result) => {
                if (result.error) {
                    setRemoved((ids) => ids.filter((id) => id !== server.id));
                    setError(result.error);
                    return;
                }
                await reload();
                router.refresh();
            });
    }

    if (!managerInstalled) return <TurnOnGameServers canAdd={canCreate} />;

    return (
        <div className="flex flex-col gap-4">
            <PageHeader
                title={t("list.gameServers")}
                description={
                    rows.length === 0
                        ? t("list.runGameServersOnYour")
                        : t("list.summary", { count: rows.length, playing })
                }
                actions={
                    canCreate ? (
                        <Button data-tour="games.new" onClick={() => setCreating(true)}>
                            <Plus className="size-4" /> {t("list.newServer")}
                        </Button>
                    ) : null
                }
            />

            {error && <p className="text-sm text-danger">{error}</p>}

            {canCreate && <DnsLeftoversNotice />}

            {rows.length === 0 ? (
                <Card data-tour="games.list">
                    <CardBody className="flex flex-col items-center gap-3 py-12 text-center">
                        <Gamepad2 className="size-8 text-muted-foreground" />
                        <p className="text-sm font-medium">{t("list.noServersYet")}</p>
                        <p className="max-w-md text-sm text-muted-foreground">
                            {t("list.pickTheGameSayWho")}
                        </p>
                        {canCreate && (
                            <Button onClick={() => setCreating(true)}>
                                <Plus className="size-4" /> {t("list.newServer")}
                            </Button>
                        )}
                    </CardBody>
                </Card>
            ) : (
                <>
                    <div data-tour="games.filters" className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-48 flex-1">
                            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={t("list.searchServersAddressesMachinesOr")}
                                className="ps-8"
                                aria-label={t("list.searchServers")}
                            />
                        </div>
                        <Select
                            value={gameFilter}
                            onValueChange={setGameFilter}
                            aria-label={t("list.filterByGame")}
                            className="w-40"
                            options={[
                                { value: "", label: t("list.everyGame") },
                                ...GAMES.map((game) => ({ value: game.id, label: game.name }))
                            ]}
                        />
                        <Select
                            value={statusFilter}
                            onValueChange={setStatusFilter}
                            aria-label={t("list.filterByStatus")}
                            className="w-40"
                            options={[
                                { value: "", label: t("list.anyStatus") },
                                { value: "online", label: t("list.online") },
                                { value: "starting", label: t("list.starting") },
                                { value: "stopped", label: t("list.stopped") },
                                { value: "problem", label: t("list.needsAttention") }
                            ]}
                        />
                        {(archivedCount > 0 || showArchived) && (
                            <Button
                                variant={showArchived ? "secondary" : "ghost"}
                                onClick={() => setShowArchived((shown) => !shown)}
                                title={
                                    showArchived
                                        ? t("list.backToTheServersYou")
                                        : t("list.theServersYouPutAway")
                                }
                            >
                                <Archive className="size-4" />
                                {archivedCount > 0
                                    ? t("list.archivedCount", { count: archivedCount })
                                    : t("list.archived")}
                            </Button>
                        )}
                    </div>

                    <div
                        data-tour="games.list"
                        className="overflow-x-auto rounded-lg border border-border"
                    >
                        <table className="w-full min-w-[52rem] text-sm">
                            <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 font-medium">{t("list.server")}</th>
                                    <SortHeader
                                        label={t("list.status")}
                                        sorted={sortKey === "status" ? sortDir : null}
                                        onClick={() => toggleSort("status")}
                                    />
                                    <SortHeader
                                        label={t("list.players")}
                                        sorted={sortKey === "players" ? sortDir : null}
                                        onClick={() => toggleSort("players")}
                                    />
                                    <th className="hidden px-3 py-2 font-medium md:table-cell">
                                        {t("list.version")}
                                    </th>
                                    <th className="px-3 py-2 font-medium">{t("list.address")}</th>
                                    <th className="hidden px-3 py-2 font-medium lg:table-cell">
                                        {t("list.machine")}
                                    </th>
                                    <th className="px-3 py-2" />
                                </tr>
                            </thead>
                            <tbody>
                                {visible.map((server) => (
                                    <ServerRow
                                        key={server.id}
                                        server={server}
                                        canManage={server.canManage}
                                        canRemove={server.canRemove}
                                        pending={pending}
                                        factsFresh={factsFresh}
                                        onSettled={() => void loadFacts()}
                                        onPref={(patch) => setPref(server, patch)}
                                        onDelete={() => {
                                            setDeleteError(null);
                                            setDeleting(server);
                                        }}
                                        onDuplicate={() =>
                                            setDuplicating({ id: server.id, name: server.name })
                                        }
                                        onRetry={() => run(() => retryDuplicateAction(server.id))}
                                        duplicateReason={
                                            server.duplicate && !server.duplicate.allowed
                                                ? duplicateRefusal(server)
                                                : null
                                        }
                                    />
                                ))}
                                {visible.length === 0 && (
                                    <tr>
                                        <td
                                            colSpan={7}
                                            className="px-3 py-10 text-center text-sm text-muted-foreground"
                                        >
                                            {filtering ? (
                                                <span className="flex flex-col items-center gap-2">
                                                    {t("list.noServerMatchesWhatYou")}
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => {
                                                            setQuery("");
                                                            setGameFilter("");
                                                            setStatusFilter("");
                                                        }}
                                                    >
                                                        {t("list.clearTheFilters")}
                                                    </Button>
                                                </span>
                                            ) : showArchived ? (
                                                t("list.nothingIsArchived")
                                            ) : (
                                                t("list.everyServerIsArchived")
                                            )}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {creating && <NewServerDialog onClose={() => setCreating(false)} />}
            {duplicating && (
                <DuplicateServerDialog
                    source={duplicating}
                    knownNames={servers.map((server) => server.name)}
                    onClose={() => setDuplicating(null)}
                    onStarted={() => {
                        setDuplicating(null);
                        router.refresh();
                    }}
                />
            )}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && !pending && setDeleting(null)}
                name={deleting?.name ?? ""}
                kind="server"
                description={t("list.theServerIsStoppedAnd")}
                error={deleteError}
                pending={pending}
                onConfirm={onConfirmDelete}
            />
        </div>
    );
}

/** A column that can be sorted by, with the arrows that say whether it is and
 *  which way. */
function SortHeader({
    label,
    sorted,
    onClick
}: {
    label: string;
    /** The direction it is sorted in, or null when the table is sorted by
     *  something else. */
    sorted: list.SortDir | null;
    onClick: () => void;
}) {
    const t = useGameText("games");
    return (
        <th className="px-3 py-2 font-medium">
            <button
                type="button"
                onClick={onClick}
                className="flex items-center gap-1 transition-colors hover:text-foreground"
                title={t("list.sortBy", { label: label.toLowerCase() })}
            >
                {label}
                {sorted === null ? (
                    <ArrowUpDown className="size-3 opacity-50" />
                ) : sorted === "asc" ? (
                    <ArrowUp className="size-3" />
                ) : (
                    <ArrowDown className="size-3" />
                )}
            </button>
        </th>
    );
}

/**
 * The page before anybody has turned game servers on.
 *
 * One app for every game rather than one per game: turning it on runs nothing,
 * and each game's own runtime arrives with the first server of it - which is why
 * what a server actually costs is said per game here rather than as one number.
 * The difference between them is an order of magnitude, and it is the one thing
 * nobody finds out until the disk is full.
 */
function TurnOnGameServers({ canAdd }: { canAdd: boolean }) {
    const t = useGameText("games");
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);

    function turnOn(): void {
        setError(null);
        startTransition(async () => {
            const result = await installGameServersAction();
            if (result.error) {
                setError(result.error);
                return;
            }
            router.refresh();
        });
    }

    return (
        <div className="flex flex-col gap-6">
            <PageHeader
                title={t("list.gameServers")}
                description={t("list.runGameServersOnYour")}
            />
            <Card>
                <CardBody className="flex flex-col gap-4 py-8">
                    <div className="flex flex-col gap-1">
                        <p className="text-sm font-medium">{t("list.runGameServers")}</p>
                        <p className="max-w-xl text-sm text-muted-foreground">
                            {t("list.createAsManyAsYou")}
                        </p>
                    </div>

                    <div className="flex flex-col gap-2">
                        {GAMES.map((game) => (
                            <div
                                key={game.id}
                                className="flex min-w-0 items-start gap-3 rounded-md border border-border px-3 py-2"
                            >
                                <GameLogo game={game} className="mt-0.5 size-8" />
                                <div className="min-w-0">
                                    <p className="text-sm font-medium">{game.name}</p>
                                    <p className="text-xs text-muted-foreground">{game.summary}</p>
                                    <p className="text-xs text-muted-foreground/80">
                                        {game.demands}
                                    </p>
                                </div>
                            </div>
                        ))}
                    </div>

                    {error && <p className="text-sm text-danger">{error}</p>}

                    {canAdd && (
                        <Button className="w-fit" onClick={turnOn} disabled={pending}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("list.turnOnGameServers")}
                        </Button>
                    )}

                    <p className="text-xs text-muted-foreground">
                        {t.rich("list.eulaNotice", {
                            eula: (chunks) => (
                                <a
                                    key="eula"
                                    href="https://www.minecraft.net/eula"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="underline underline-offset-2 hover:text-foreground"
                                >
                                    {chunks}
                                </a>
                            )
                        })}
                    </p>
                </CardBody>
            </Card>
        </div>
    );
}

/** The world's files, in the same explorer every other file in Polaris is
 *  browsed from. Null for a server that has no container to browse. Each game
 *  keeps them somewhere else, and landing on an empty directory reads as a server
 *  with nothing in it. */
function filesHref(applicationId: string | null, game: GameId | null): string | null {
    return applicationId ? `/drive?c=container:${applicationId}&p=${filesRoot(game)}` : null;
}

/** Where each game keeps the files somebody came here to look at. */
function filesRoot(game: GameId | null): string {
    switch (game) {
        case "ark":
            return "/app";
        case "fivem":
            return "/config";
        default:
            return "/data";
    }
}

/** Why a server has no files to browse: it has never been deployed, so there is
 *  no container and nothing on disk. A stopped one is browsable - its files are
 *  read out of the volumes it leaves behind. */
function ServerRow({
    server,
    canManage,
    canRemove,
    pending,
    factsFresh,
    onSettled,
    onPref,
    onDelete,
    onDuplicate,
    onRetry,
    duplicateReason
}: {
    server: list.ServerView;
    canManage: boolean;
    canRemove: boolean;
    pending: boolean;
    /** Whether the facts were read on this visit rather than kept from an earlier one. */
    factsFresh: boolean;
    /** Told when a power action on this row went through, to re-read the facts. */
    onSettled: () => void;
    onPref: (patch: { favorite?: boolean; archived?: boolean }) => void;
    onDelete: () => void;
    onDuplicate: () => void;
    onRetry: () => void;
    /** Why this viewer cannot duplicate it, or null when they can. */
    duplicateReason: string | null;
}) {
    const t = useGameText("games");
    const { facts, live } = server;
    const mayDuplicate = server.duplicate?.allowed === true;
    const canDuplicate = mayDuplicate && !server.copy;
    const failedCopy = server.copy?.stage === "failed";
    const definition = GAMES.find((game) => game.id === server.game) ?? null;
    const href = `/game-servers/${server.id}`;
    const files = filesHref(server.applicationId, server.game);
    const address = facts?.address ?? null;
    const toast = useToast();
    // Start and Stop land on the row the moment they are pressed: the button
    // flips and the badge says Starting or Stopping while the request runs, and
    // a refusal puts the row back and says why. Nothing else on the page waits
    // for it - a stop is seconds of writing the world out and waiting for the
    // container, and holding the table for that read as a frozen page.
    const [settling, setSettling] = useState(false);
    const [redeploying, setRedeploying] = useState(false);
    const [running, setRunning, powering] = useOptimisticValue(
        facts?.running ?? false,
        (next: boolean) =>
            requestPower(server.id, next ? "start" : "stop", t("errors.couldNotChangeTheServer")),
        {
            onSaved: (next) => {
                // Up as far as Polaris is concerned, but the live reading may
                // still have the container down from before; it says Starting
                // until that reading moves rather than flashing Not running.
                setSettling(next);
                onSettled();
            },
            onRefused: (message) => toast.show({ title: server.name, body: message })
        }
    );
    useEffect(() => {
        if (live?.containerRunning !== false) setSettling(false);
    }, [live]);
    useEffect(() => {
        if (!settling) return;
        const timer = setTimeout(() => setSettling(false), SETTLE_MS);
        return () => clearTimeout(timer);
    }, [settling]);
    const power = list.rowPower({ redeploying, powering, running, settling });
    const busy = powering || redeploying;
    // The reading with what this viewer just did laid over it, for the badge.
    const shown = list.withPower(
        {
            ...server,
            facts: facts && facts.running !== running ? { ...facts, running } : facts
        },
        power
    );

    function redeploy(): void {
        setRedeploying(true);
        void requestPower(server.id, "redeploy", t("errors.couldNotRedeployTheServer")).then(
            (result) => {
                setRedeploying(false);
                if (result.error) toast.show({ title: server.name, body: result.error });
                else onSettled();
            }
        );
    }
    // Start and stop act on what the server is meant to be doing, which is the
    // first read - so they are offered as soon as it lands rather than waiting on
    // the containers to be asked who is playing. A kept copy is not that read: the
    // server may have been started or stopped since.
    const known = factsFresh && facts !== null;
    const browsable = list.canBrowseFiles(server);
    const router = useRouter();

    function openFromRow(event: MouseEvent): void {
        const intent = rowClickIntent({
            target: event.target instanceof Element ? event.target : null,
            button: event.button,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            selection: window.getSelection()?.toString() ?? ""
        });
        if (intent === "open") router.push(href);
        else if (intent === "new-tab") window.open(href, "_blank", "noopener");
    }

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <tr
                    className="cursor-pointer border-t border-border hover:bg-card-hover"
                    // The whole row opens the server, not only its name - see
                    // `row-open`. The name is still the link a keyboard reaches.
                    onClick={(event) => openFromRow(event.nativeEvent)}
                    onAuxClick={(event) => openFromRow(event.nativeEvent)}
                    // Delete on the row's name (or any of its buttons) asks, as the
                    // menu's own item does; Enter on the name is the link opening.
                    onKeyDown={(event) => {
                        if (!canRemove || pending) return;
                        if (!shortcutPressed(event.nativeEvent, "general.delete")) return;
                        event.preventDefault();
                        onDelete();
                    }}
                >
                    <td className="px-3 py-2">
                        {/* The game's own mark beside the name, because a table of
                            servers of several games is scanned for "the ARK one"
                            long before it is read. */}
                        <div className="flex min-w-0 items-center gap-2">
                            {definition && <GameLogo game={definition} className="size-6" />}
                            <div className="min-w-0">
                                <Link
                                    href={href}
                                    className="block max-w-full truncate font-medium hover:underline"
                                    title={server.name}
                                >
                                    {server.name}
                                </Link>
                                {/* Not the machine: that has a column of its own. */}
                                <span
                                    className="block truncate text-xs text-muted-foreground"
                                    title={server.catalogName}
                                >
                                    {server.catalogName}
                                </span>
                            </div>
                        </div>
                    </td>
                    <td className="px-3 py-2">
                        <StatusCell server={shown} />
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                        <PlayersCell facts={facts} live={live} />
                    </td>
                    <td className="hidden px-3 py-2 md:table-cell">
                        <VersionCell facts={facts} />
                    </td>
                    <td className="px-3 py-2">
                        <AddressCell name={server.name} facts={facts} fresh={factsFresh} />
                    </td>
                    <td className="hidden px-3 py-2 text-xs text-muted-foreground lg:table-cell">
                        {facts === null ? (
                            <Skeleton className="h-4 w-24" />
                        ) : (
                            (facts.serverName ?? "-")
                        )}
                    </td>
                    <td className="px-3 py-2">
                        <div className="flex flex-nowrap justify-end gap-1">
                            <IconButton
                                label={
                                    server.favorite
                                        ? t("list.unfavoriteNamed", { name: server.name })
                                        : t("list.favoriteNamed", { name: server.name })
                                }
                                disabled={pending}
                                onClick={() => onPref({ favorite: !server.favorite })}
                            >
                                <Star
                                    className={cn(
                                        "size-4",
                                        server.favorite && "fill-amber-400 text-amber-400"
                                    )}
                                />
                            </IconButton>
                            <IconLink
                                label={t("list.openNamed", { name: server.name })}
                                href={href}
                            >
                                <ExternalLink className="size-4" />
                            </IconLink>
                            {files && (
                                <IconLink
                                    label={
                                        browsable
                                            ? t("list.filesOf", { name: server.name })
                                            : t("list.filesNeedDeploy")
                                    }
                                    href={files}
                                    disabled={!browsable}
                                >
                                    <FolderOpen className="size-4" />
                                </IconLink>
                            )}
                            {canManage && (
                                <IconButton
                                    label={
                                        running
                                            ? t("list.stopNamed", { name: server.name })
                                            : t("list.startNamed", { name: server.name })
                                    }
                                    disabled={busy || !known || !server.applicationId}
                                    onClick={() => setRunning(!running)}
                                >
                                    {busy ? (
                                        <Loader2 className="size-4 animate-spin" />
                                    ) : running ? (
                                        <Square className="size-4" />
                                    ) : (
                                        <Play className="size-4" />
                                    )}
                                </IconButton>
                            )}
                            {failedCopy && mayDuplicate && (
                                <IconButton
                                    label={t("duplicate.retryNamed", { name: server.name })}
                                    disabled={pending}
                                    onClick={onRetry}
                                >
                                    <RotateCcw className="size-4" />
                                </IconButton>
                            )}
                            {canDuplicate && (
                                <IconButton
                                    label={t("duplicate.duplicateNamed", { name: server.name })}
                                    disabled={pending}
                                    onClick={onDuplicate}
                                >
                                    <CopyPlus className="size-4" />
                                </IconButton>
                            )}
                            {canRemove && (
                                <IconButton
                                    label={t("list.deleteNamed", { name: server.name })}
                                    disabled={pending}
                                    onClick={onDelete}
                                >
                                    <Trash2 className="size-4" />
                                </IconButton>
                            )}
                        </div>
                    </td>
                </tr>
            </ContextMenuTrigger>

            <ContextMenuContent>
                <ContextMenuLabel>{server.name}</ContextMenuLabel>
                <ContextMenuSeparator />
                <ContextMenuItem asChild>
                    <Link href={href}>
                        <ExternalLink className="size-4" /> {t("list.open")}
                        <MenuShortcut keys="Enter" />
                    </Link>
                </ContextMenuItem>
                {files &&
                    (browsable ? (
                        <ContextMenuItem asChild>
                            <Link href={files}>
                                <FolderOpen className="size-4" /> {t("list.files")}
                            </Link>
                        </ContextMenuItem>
                    ) : (
                        // A disabled item takes no pointer events, so it says why
                        // it is disabled rather than holding the reason in a
                        // tooltip nobody can reach.
                        <ContextMenuItem disabled>
                            <FolderOpen className="size-4" /> {t("list.files")}
                            <span className="ms-auto ps-3 text-xs">
                                {t("list.filesNeedDeploy")}
                            </span>
                        </ContextMenuItem>
                    ))}
                {known && address && (
                    <ContextMenuItem onSelect={() => void writeClipboardText(address)}>
                        <Copy className="size-4" /> {t("list.copyAddress")}
                    </ContextMenuItem>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem
                    disabled={pending}
                    onSelect={() => onPref({ favorite: !server.favorite })}
                >
                    <Star
                        className={cn("size-4", server.favorite && "fill-amber-400 text-amber-400")}
                    />
                    {server.favorite ? t("list.removeFromFavorites") : t("list.addToFavorites")}
                </ContextMenuItem>
                <ContextMenuItem
                    disabled={pending}
                    onSelect={() => onPref({ archived: !server.archived })}
                >
                    {server.archived ? (
                        <ArchiveRestore className="size-4" />
                    ) : (
                        <Archive className="size-4" />
                    )}
                    {server.archived ? t("list.putBackInTheList") : t("list.archive")}
                </ContextMenuItem>
                {canManage && (
                    <>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                            disabled={busy || !known || !server.applicationId}
                            onSelect={() => setRunning(!running)}
                        >
                            {running ? <Square className="size-4" /> : <Play className="size-4" />}
                            {running ? t("list.stop") : t("list.start")}
                        </ContextMenuItem>
                        <ContextMenuItem
                            disabled={busy || !server.applicationId}
                            onSelect={redeploy}
                        >
                            <RefreshCw className="size-4" /> {t("list.redeploy")}
                        </ContextMenuItem>
                    </>
                )}
                <ContextMenuSeparator />
                {failedCopy && mayDuplicate ? (
                    <ContextMenuItem disabled={pending} onSelect={onRetry}>
                        <RotateCcw className="size-4" /> {t("duplicate.retry")}
                    </ContextMenuItem>
                ) : canDuplicate ? (
                    <ContextMenuItem disabled={pending} onSelect={onDuplicate}>
                        <CopyPlus className="size-4" /> {t("duplicate.duplicate")}
                    </ContextMenuItem>
                ) : (
                    // Disabled items take no pointer events, so the reason is
                    // written on the item rather than kept in a tooltip.
                    <ContextMenuItem disabled>
                        <CopyPlus className="size-4" /> {t("duplicate.duplicate")}
                        <span className="ms-auto min-w-0 max-w-48 truncate ps-3 text-xs">
                            {server.copy && !failedCopy
                                ? t("duplicate.stillCopying")
                                : duplicateReason}
                        </span>
                    </ContextMenuItem>
                )}
                {canRemove && (
                    <>
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="danger" disabled={pending} onSelect={onDelete}>
                            <Trash2 className="size-4" /> {t("list.delete")}
                            <ShortcutHint id="general.delete" />
                        </ContextMenuItem>
                    </>
                )}
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** Who is on, and the names behind the count for a server small enough to say. A
 *  server that is not meant to be up has nobody on it, which is known without
 *  asking it. */
function PlayersCell({
    facts,
    live
}: {
    facts: GameServerFacts | null;
    live: GameServerLive | null;
}) {
    const t = useGameText("games");
    // A server nobody can be on still has a size, and it is worth saying: "0 / 20"
    // is the same shape as every other row, where a dash reads as "not known" and
    // makes the column impossible to scan down.
    const answering = live?.answering ?? false;
    if (!answering && facts === null) return <Skeleton className="h-4 w-12" />;
    const online = answering ? (live?.online ?? 0) : 0;
    const total = (answering ? live?.max : null) || facts?.slots;
    if (!total) return <span>-</span>;
    return (
        <span
            className={cn("flex items-center gap-1", !answering && "text-muted-foreground/60")}
            title={
                !answering
                    ? t("list.nobodyCanBeOnThe")
                    : live && live.players.length > 0
                      ? live.players.join(", ")
                      : t("list.nobodyIsPlayingRightNow")
            }
        >
            <Users className="size-3.5" />
            {online} / {total}
        </span>
    );
}

/**
 * What the server runs, for the games where it decides who can join.
 *
 * Minecraft, in practice: a client is one release and so is the server, and
 * "which version is that one again" is the question this table was being read to
 * answer. The software beside it (Paper, Fabric) is the other half - it is what
 * decides whether a plugin or a mod fits. Games that update themselves have
 * nothing useful to put here.
 */
function VersionCell({ facts }: { facts: GameServerFacts | null }) {
    const t = useGameText("games");
    if (facts === null) return <Skeleton className="h-4 w-16" />;
    const release = list.releaseLabel(facts);
    if (!release) return <span className="text-xs text-muted-foreground">-</span>;
    return (
        <div className="flex min-w-0 flex-col">
            <span className="truncate text-xs" title={release}>
                {release}
            </span>
            {facts.crossplay && (
                <span
                    className="truncate text-xs text-muted-foreground"
                    title={t("list.bedrockClientsCanJoinThis")}
                >
                    {t("list.bedrockToo")}
                </span>
            )}
        </div>
    );
}

/** Where a player connects. The name when it has one, the machine's address when
 *  it does not, and why there is neither when there is neither. */
function AddressCell({
    name,
    facts,
    fresh
}: {
    name: string;
    facts: GameServerFacts | null;
    /** False while `facts` is the kept reading: the address is shown, not copied. */
    fresh: boolean;
}) {
    const schemaText = useSchemaText();
    const t = useGameText("games");
    if (facts === null) return <Skeleton className="h-4 w-40" />;
    if (!facts.address) {
        return (
            <span className="text-xs text-muted-foreground">
                {schemaText(facts.message) ?? t("list.noAddressYet")}
            </span>
        );
    }
    return (
        <div className="flex min-w-0 items-center gap-1">
            <code className="truncate font-mono text-xs" title={facts.address}>
                {facts.address}
            </code>
            {fresh && <CopyButton value={facts.address} label={t("list.addressOf", { name })} />}
        </div>
    );
}

/**
 * What the server is doing, and since when.
 *
 * The same shape a player's row has, for the same reason: "Stopped" is the same
 * word whether it went down ten minutes ago or in March, and those are not the
 * same server. A server that is up says how long it has been, which is what tells
 * a restart loop from a world that has been fine all week.
 */
function StatusCell({ server }: { server: list.ServerView }) {
    if (server.copy) return <CopyStatus copy={server.copy} />;
    return <ServerStatusCell server={server} />;
}

function ServerStatusCell({ server }: { server: list.ServerView }) {
    const t = useGameText("games");
    const format = useDisplayFormat();
    const badge = list.STATUS_BADGE[list.statusOf(server)];
    const line = list.uptimeLine(server);

    return (
        <div className="flex flex-col items-start gap-0.5">
            <Badge {...(badge.variant ? { variant: badge.variant } : {})}>{t(badge.label)}</Badge>
            {line && (
                <span
                    className="whitespace-nowrap text-xs text-muted-foreground"
                    title={format.dateTime(line.at)}
                >
                    {t(line.prefix)} {relativeTime(line.at, format)}
                </span>
            )}
        </div>
    );
}

function IconButton({
    label,
    onClick,
    disabled,
    children
}: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    children: ReactNode;
}) {
    return (
        <Button
            size="icon"
            variant="ghost"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            title={label}
        >
            {children}
        </Button>
    );
}

/** The same control, for the ones that open a page. A link rather than a click
 *  handler so it can be middle-clicked, opened in a tab, or copied - unless it
 *  leads somewhere that has nothing to show, in which case it is a disabled button
 *  saying why rather than a link to an empty page. */
function IconLink({
    label,
    href,
    disabled,
    children
}: {
    label: string;
    href: string;
    disabled?: boolean;
    children: ReactNode;
}) {
    if (disabled) {
        // The title goes on the wrapper, not the button: a disabled control takes
        // no pointer events, so the reason it is disabled would never be readable
        // on the one thing somebody would hover to ask.
        return (
            <span title={label} className="inline-flex">
                <Button size="icon" variant="ghost" disabled aria-label={label}>
                    {children}
                </Button>
            </span>
        );
    }
    return (
        <Button size="icon" variant="ghost" asChild aria-label={label} title={label}>
            <Link href={href}>{children}</Link>
        </Button>
    );
}
