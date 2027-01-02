"use client";

/** The Games library: every game and the way into each, and the way to use
 *  this phone as the controller of a game open on another screen. Rooms are
 *  not here: each game with rooms offers them on its own page; its card says
 *  only that it has them and how many public ones are open. */

import Link from "next/link";
import { useProgress } from "./progress/use-progress";
import { useArcadeT } from "./i18n";
import { call } from "./party/api";
import { Rankings } from "./rankings/rankings";
import { PARTY_GAMES } from "../games/party/definitions";
import { GameCover } from "./game-cover";
import { LiveTvCard } from "./live/tv";
import { PlayOnTv, useHasTv } from "./play-on-tv";
import { GAMES } from "../games/registry";
import { useEffect, useMemo, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { GENRES, type GameDefinition, type Genre } from "../games/types";
import { Flame, Gamepad2, Play, Search, Settings2, Trophy } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select
} from "@polaris/ui";

type Counts = { ok: true; counts: Readonly<Record<string, number>> } | { ok: false };
type Players = "all" | "solo" | "together";

/** Lower case with the accents taken off, so "linea" finds "línea". */
const fold = (text: string) =>
    text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/** Whether every word typed appears in the game's name, summary or other names. */
function matches(haystack: string, query: string): boolean {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const folded = fold(haystack);
    return words.every((word) => folded.includes(word));
}

/** The reader's level across every game, once there is something to show. */
function ProfileSummary() {
    const t = useArcadeT();
    const { data } = useProgress(null);
    if (!data?.overall.played) return null;
    const { level, wins } = data.overall;
    return <p className="mt-1 text-sm font-medium">{t("progress.profile", { level, wins })}</p>;
}

/** The days in a row the word of the day has been won, on its card. */
function DailyStreak() {
    const t = useArcadeT();
    const [streak, setStreak] = useState(0);
    useEffect(() => {
        let live = true;
        void call<{ streak: number }>("daily").then((answer) => {
            if (live && answer.ok) setStreak(answer.data.streak ?? 0);
        });
        return () => {
            live = false;
        };
    }, []);
    if (!streak) return null;
    return (
        <span className="flex items-center gap-1 text-xs font-medium">
            <Flame className="h-4 w-4 text-warning" aria-hidden />
            {t("daily.streak", { count: streak })}
        </span>
    );
}

/** Every ranked game's rankings, one at a time, without opening the game. */
function RankingsButton() {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button variant="outline" className="w-full" onClick={() => setOpen(true)}>
                <Trophy className="h-4 w-4" aria-hidden />
                {t("rankings.title")}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("rankings.title")}</DialogTitle>
                    </DialogHeader>
                    <GameRankings />
                </DialogContent>
            </Dialog>
        </>
    );
}

/** Starts from the word of the day each time the dialog opens it. */
function GameRankings() {
    const t = useArcadeT();
    const [id, setId] = useState("five-keys");
    const game = PARTY_GAMES.find((each) => each.id === id)!;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Select
                value={id}
                onValueChange={setId}
                aria-label={t("rankings.game")}
                options={PARTY_GAMES.map((each) => ({
                    value: each.id,
                    label: t(`games.${each.id}.name` as never)
                }))}
            />
            <Rankings key={id} game={game.party!} gameId={id} />
        </div>
    );
}

export function GamesScreen({ together }: { together: boolean }) {
    const t = useArcadeT();
    const [query, setQuery] = useState("");
    const [players, setPlayers] = useState<Players>("all");
    const [genre, setGenre] = useState<Genre | null>(null);
    const text = (game: GameDefinition) =>
        [
            t(`games.${game.id}.name` as never),
            t(`games.${game.id}.summary` as never),
            t(`games.${game.id}.aliases` as never)
        ].join(" ");
    const shown = useMemo(
        () =>
            GAMES.filter(
                (game) =>
                    (players === "all" ||
                        (players === "solo" ? game.solo : game.multiplayer)) &&
                    (genre === null || game.genres.includes(genre)) &&
                    matches(text(game), query)
            ),
        // `text` reads the locale through `t`, which changes with it
        [query, players, genre, t]
    );
    const filtered = query.trim() !== "" || players !== "all" || genre !== null;
    const genres = GENRES.filter((each) => GAMES.some((game) => game.genres.includes(each)));
    const hasTv = useHasTv();
    const withRooms = together && GAMES.some((game) => game.rooms);
    const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});

    useEffect(() => {
        if (!withRooms) return;
        let live = true;
        void (hostUi.arcadeRooms.publicRoomCounts() as Promise<Counts>)
            .then((answer) => live && answer.ok && setCounts(answer.counts))
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [withRooms]);

    return (
        <div className="mx-auto w-full max-w-5xl px-4 py-6">
            <div className="flex min-w-0 flex-wrap items-start gap-3">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h1 className="text-xl font-semibold">{t("title")}</h1>
                    <p className="mt-1 text-sm text-muted-foreground">{t("intro")}</p>
                    <ProfileSummary />
                </div>
                <div className="ms-auto max-sm:w-full">
                    <RankingsButton />
                </div>
                <Button asChild variant="outline" className="max-sm:w-full">
                    <Link href="/games/controllers">
                        <Settings2 className="h-4 w-4" aria-hidden />
                        {t("controllers.title")}
                    </Link>
                </Button>
                <Button asChild variant="outline" className="max-sm:w-full">
                    <Link href="/games/pad" title={t("phonePadIntro")}>
                        <Gamepad2 className="h-4 w-4" aria-hidden />
                        {t("phonePad")}
                    </Link>
                </Button>
            </div>
            <div className="mt-5 flex min-w-0 flex-col gap-3">
                <div className="relative min-w-0">
                    <Search
                        className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <Input
                        type="search"
                        className="ps-8"
                        value={query}
                        placeholder={t("search")}
                        aria-label={t("search")}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <SegmentedControl
                        value={players}
                        onValueChange={(value) => setPlayers(value as Players)}
                        options={[
                            { value: "all", label: t("filterAll") },
                            { value: "solo", label: t("filterSolo") },
                            { value: "together", label: t("filterTogether") }
                        ]}
                    />
                    {genres.map((each) => (
                        <Button
                            key={each}
                            size="sm"
                            variant={genre === each ? "primary" : "outline"}
                            aria-pressed={genre === each}
                            onClick={() => setGenre(genre === each ? null : each)}
                        >
                            {t(`genres.${each}` as never)}
                        </Button>
                    ))}
                </div>
            </div>
            {GAMES.length === 0 ? (
                <p className="mt-6 text-sm text-muted-foreground">{t("empty")}</p>
            ) : shown.length === 0 ? (
                <div className="mt-6 flex min-w-0 flex-col items-start gap-3">
                    <p className="text-sm text-muted-foreground">{t("noMatch")}</p>
                    {filtered && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                setQuery("");
                                setPlayers("all");
                                setGenre(null);
                            }}
                        >
                            {t("clearFilters")}
                        </Button>
                    )}
                </div>
            ) : (
                <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {shown.map((game) => {
                        const Icon = game.icon;
                        const open = counts[game.id] ?? 0;
                        return (
                            <li key={game.id} className="flex min-w-0">
                                <Card className="flex w-full flex-col overflow-hidden">
                                    <Link
                                        href={`/games/${game.id}`}
                                        tabIndex={-1}
                                        aria-hidden
                                        className="block transition-opacity hover:opacity-90"
                                    >
                                        <GameCover game={game} />
                                    </Link>
                                    <CardBody className="flex min-w-0 flex-1 flex-col gap-3">
                                        <div className="flex min-w-0 items-center gap-3">
                                            <Icon className="h-8 w-8 shrink-0" aria-hidden />
                                            <div className="min-w-0">
                                                <p className="truncate font-medium">
                                                    {t(`games.${game.id}.name` as never)}
                                                </p>
                                                <p className="text-xs text-muted-foreground">
                                                    {game.party || game.live
                                                        ? t(game.live ? "live.card" : "party.card")
                                                        : game.multiplayer
                                                          ? t("multiplayer")
                                                          : t("solo")}
                                                </p>
                                            </div>
                                        </div>
                                        {game.rooms && (
                                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                                <Badge>{t("multiplayerBadge")}</Badge>
                                                {together && open > 0 && (
                                                    <span className="text-xs text-muted-foreground">
                                                        {t("openRooms", { count: open })}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        <p className="text-sm text-muted-foreground">
                                            {t(`games.${game.id}.summary` as never)}
                                        </p>
                                        {game.party === "word" && <DailyStreak />}
                                        <div className="mt-auto flex flex-wrap gap-2">
                                            <Button asChild size="sm">
                                                <Link href={`/games/${game.id}`}>
                                                    <Play className="h-4 w-4" aria-hidden />
                                                    {t("play")}
                                                </Link>
                                            </Button>
                                            {hasTv && together && game.live && (
                                                <LiveTvCard gameId={game.id} kind={game.live} />
                                            )}
                                            {hasTv && !game.live && (!game.party || together) && (
                                                <PlayOnTv gameId={game.id} party={game.party} compact />
                                            )}
                                        </div>
                                    </CardBody>
                                </Card>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
