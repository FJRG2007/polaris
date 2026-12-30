"use client";

/**
 * The games a call can play, as a launcher: a search box, the games the
 * reader played in calls lately, and every game as a card with its cover.
 * Picking one starts it for the call, or joins it when it is the one running.
 */

import { cn, Input } from "@polaris/ui";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { ActivitySession } from "@/lib/chat/call-activity";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CallActivityOffer } from "@/lib/app-extensions/types";
import { AppSlotView } from "@/components/app-extensions/installed-client";

const RECENT_KEY = "polaris.callGames.recent";
const RECENT_MAX = 8;

/** The games this browser played in calls, newest first. */
export function readRecentGames(): string[] {
    try {
        const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
        return Array.isArray(raw)
            ? raw.filter((id): id is string => typeof id === "string").slice(0, RECENT_MAX)
            : [];
    } catch {
        return [];
    }
}

/** Puts a game first among the recent ones. */
export function noteRecentGame(id: string) {
    try {
        const next = [id, ...readRecentGames().filter((each) => each !== id)].slice(0, RECENT_MAX);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
        // Storage refused (private mode, full): the list stays as it was
    }
}

/** Lower case with the accents taken off. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Whether every word typed is in the game's name or summary. */
export function gameMatches(game: Pick<CallActivityOffer, "name" | "summary">, query: string) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const text = fold(`${game.name} ${game.summary ?? ""}`);
    return words.every((word) => text.includes(word));
}

export function CallGamesPicker({
    games,
    session,
    playing,
    busy,
    onPick
}: {
    games: readonly CallActivityOffer[];
    session: ActivitySession | null;
    playing: boolean;
    busy: boolean;
    onPick: (id: string) => void;
}) {
    const t = useTranslations("chat");
    const [query, setQuery] = useState("");
    const [recent] = useState(readRecentGames);
    const shown = useMemo(() => games.filter((game) => gameMatches(game, query)), [games, query]);
    const recents = useMemo(
        () =>
            query.trim()
                ? []
                : recent
                      .map((id) => games.find((game) => game.id === id))
                      .filter((game): game is CallActivityOffer => Boolean(game)),
        [games, recent, query]
    );
    const pick = (id: string) => {
        noteRecentGame(id);
        onPick(id);
    };
    // One game at a time in a call: another cannot start while it runs
    const blocked = (id: string) =>
        busy || (session !== null && session.game !== id) || (session?.game === id && playing);

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="relative min-w-0">
                <Search
                    aria-hidden
                    className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                    type="search"
                    autoFocus
                    className="ps-8"
                    value={query}
                    placeholder={t("callGames.search")}
                    aria-label={t("callGames.search")}
                    onChange={(event) => setQuery(event.target.value)}
                />
            </div>
            {recents.length > 0 && (
                <section className="flex min-w-0 flex-col gap-2">
                    <h3 className="text-sm font-semibold">{t("callGames.recent")}</h3>
                    <ul className="flex min-w-0 gap-2 overflow-x-auto pb-1">
                        {recents.map((game) => (
                            <li key={game.id} className="shrink-0">
                                <button
                                    type="button"
                                    title={game.name}
                                    aria-label={game.name}
                                    disabled={blocked(game.id)}
                                    onClick={() => pick(game.id)}
                                    className="block h-14 w-24 overflow-hidden rounded-xl border bg-muted transition-transform hover:scale-105 focus-visible:scale-105 disabled:opacity-50"
                                >
                                    <AppSlotView slot={game.cover} />
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-semibold">{t("callGames.all")}</h3>
                {shown.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("callGames.noMatch")}</p>
                ) : (
                    <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                        {shown.map((game) => (
                            <li key={game.id} className="min-w-0">
                                <GameCard
                                    game={game}
                                    session={session}
                                    disabled={blocked(game.id)}
                                    onPick={() => pick(game.id)}
                                />
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}

function GameCard({
    game,
    session,
    disabled,
    onPick
}: {
    game: CallActivityOffer;
    session: ActivitySession | null;
    disabled: boolean;
    onPick: () => void;
}) {
    const t = useTranslations("chat");
    const running = session?.game === game.id;
    const other = session !== null && !running;
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onPick}
            className={cn(
                "flex w-full min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-start transition-colors hover:border-border-strong focus-visible:border-border-strong disabled:cursor-not-allowed disabled:opacity-60",
                running && "border-primary"
            )}
        >
            <div className="relative w-full overflow-hidden">
                <AppSlotView slot={game.cover} />
                {running && session && (
                    <span className="absolute end-2 top-2 max-w-[calc(100%-1rem)] truncate rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
                        {t("callGames.running")} -{" "}
                        {t("callGames.playing", { count: session.players.length })}
                    </span>
                )}
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 p-3">
                <span className="truncate font-medium" title={game.name}>
                    {game.name}
                </span>
                {game.summary && (
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                        {game.summary}
                    </span>
                )}
                {other && (
                    <span className="text-xs text-muted-foreground">
                        {t("callGames.oneAtATime")}
                    </span>
                )}
                <span className="mt-1 text-xs font-medium text-primary">
                    {running ? t("callGames.join") : t("callGames.start")}
                </span>
            </div>
        </button>
    );
}
