"use client";

/**
 * A game's rankings among friends and colleagues, today's and all time, with
 * the reader's own row held in view and a card for whoever is pressed.
 */

import { call } from "../party/api";
import { useArcadeT } from "../i18n";
import { ChallengeButton } from "./challenge";
import { hostUi } from "@polaris/app-host/client";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PartyKind } from "../../lib/party/schema";
import type { Board, Ranked, Span } from "../../lib/progress/leaderboard";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    SegmentedControl,
    Skeleton,
    Switch
} from "@polaris/ui";

type Answer = Board & { readonly shared: boolean; readonly canChallenge: boolean };
type AccountFace = (props: { person: { id: string; name: string }; size?: number }) => ReactNode;

/** A time as minutes and seconds. */
export const clock = (ms: number) =>
    `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function Face({ row, size }: { row: Ranked; size: number }) {
    const Avatar = (hostUi as { avatar?: { Avatar?: AccountFace } }).avatar?.Avatar;
    return Avatar ? <Avatar person={{ id: row.userId, name: row.name }} size={size} /> : null;
}

function useStats(game: PartyKind, span: Span) {
    const t = useArcadeT();
    return (row: Ranked): string =>
        [
            t("progress.level", { level: row.level }),
            t("progress.rowWins", { wins: row.wins }),
            ...(row.streak ? [t("rankings.streak", { count: row.streak })] : []),
            ...(row.best === null
                ? []
                : [
                      game === "word"
                          ? t("rankings.bestGuesses", { count: row.best })
                          : t("rankings.best", { score: row.best })
                  ]),
            ...(span === "today" && row.guesses !== null
                ? [t("rankings.guesses", { count: row.guesses })]
                : []),
            ...(row.durationMs === null ? [] : [clock(row.durationMs)])
        ].join(" - ");
}

function Movement({ change }: { change: number | null }) {
    const t = useArcadeT();
    if (!change) return <span className="w-8 shrink-0" />;
    const up = change > 0;
    const Icon = up ? ArrowUp : ArrowDown;
    return (
        <span
            className={`flex w-8 shrink-0 items-center text-xs ${up ? "text-success" : "text-danger"}`}
        >
            <Icon className="h-3 w-3" aria-hidden />
            <span aria-hidden>{Math.abs(change)}</span>
            <span className="sr-only">
                {t(up ? "rankings.up" : "rankings.down", { count: Math.abs(change) })}
            </span>
        </span>
    );
}

export function Rankings({ game, gameId }: { game: PartyKind; gameId: string }) {
    const t = useArcadeT();
    const [span, setSpan] = useState<Span>(game === "word" ? "today" : "all");
    const [board, setBoard] = useState<Answer | null>(null);
    const [listed, setListed] = useState(true);
    // The page that could not be read: "" for the first one
    const [failed, setFailed] = useState<string | null>(null);
    const [shown, setShown] = useState<Ranked | null>(null);
    const stats = useStats(game, span);
    const asked = useRef(0);

    const load = async (cursor?: string) => {
        const turn = ++asked.current;
        const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
        setFailed(null);
        const answer = await call<Answer>(
            `progress/leaderboard?game=${game}&span=${span}${query}`
        );
        // A tab changed while this was on its way
        if (turn !== asked.current) return;
        if (!answer.ok || !answer.data.rows) return setFailed(cursor ?? "");
        const page = answer.data;
        setListed(page.shared !== false);
        setBoard((seen) =>
            cursor && seen
                ? { ...page, rows: [...seen.rows, ...page.rows], you: seen.you }
                : page
        );
    };
    useEffect(() => {
        setBoard(null);
        void load();
    }, [game, span]);

    const share = async (next: boolean) => {
        setListed(next);
        const answer = await call("progress", "PUT", { shared: next });
        if (!answer.ok) setListed(!next);
    };

    const line = (row: Ranked) => (
        <button
            type="button"
            data-you={row.you || undefined}
            onClick={() => setShown(row)}
            className={`flex w-full min-w-0 items-center gap-2 rounded-lg border p-2 text-start text-sm ${row.you ? "border-primary bg-primary/10" : "border-transparent"}`}
        >
            <span className="w-6 shrink-0 text-end text-muted-foreground">{row.rank}</span>
            <Movement change={row.change} />
            <Face row={row} size={28} />
            <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" title={row.name}>
                    {row.you ? `${row.name} (${t("progress.you")})` : row.name}
                </span>
                <span className="block break-words text-xs text-muted-foreground">
                    {stats(row)}
                </span>
            </span>
            <span className="shrink-0 font-semibold">
                {t("rankings.points", { count: row.points })}
            </span>
        </button>
    );
    const pinned = board?.you && !board.rows.some((row) => row.you) ? board.you : null;

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{t("rankings.title")}</h3>
                <SegmentedControl
                    size="sm"
                    value={span}
                    onValueChange={setSpan}
                    aria-label={t("rankings.title")}
                    options={[
                        { value: "today", label: t("rankings.today") },
                        { value: "all", label: t("rankings.all") }
                    ]}
                />
            </div>
            <label className="flex items-center gap-2 text-sm">
                <Switch
                    checked={listed}
                    onChange={(next) => void share(next)}
                    aria-label={t("progress.share")}
                />
                {t("progress.share")}
            </label>
            {!board && failed === null && <Skeleton aria-busy="true" className="h-16 w-full" />}
            {failed !== null && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <p role="alert">{t("progress.leaderboardFailed")}</p>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void load(failed || undefined)}
                    >
                        {t("progress.retry")}
                    </Button>
                </div>
            )}
            {board && !board.rows.some((row) => !row.you) && (
                <p className="text-sm text-muted-foreground">{t("progress.leaderboardEmpty")}</p>
            )}
            <ol className="flex min-w-0 flex-col gap-1">
                {board?.rows.map((row) => (
                    <li key={row.userId} className="min-w-0">
                        {line(row)}
                    </li>
                ))}
            </ol>
            {board?.next && failed === null && (
                <Button
                    size="sm"
                    variant="outline"
                    className="self-start"
                    onClick={() => void load(board.next!)}
                >
                    {t("progress.more")}
                </Button>
            )}
            {pinned && <div className="sticky bottom-0 min-w-0 border-t bg-card pt-1">{line(pinned)}</div>}
            <Dialog open={shown !== null} onOpenChange={(open) => !open && setShown(null)}>
                {shown && (
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle className="break-words">{shown.name}</DialogTitle>
                        </DialogHeader>
                        <div className="flex min-w-0 items-center gap-3">
                            <Face row={shown} size={56} />
                            <div className="min-w-0">
                                <p className="font-semibold">
                                    {t("rankings.place", { rank: shown.rank })} -{" "}
                                    {t("rankings.points", { count: shown.points })}
                                </p>
                                <p className="break-words text-sm text-muted-foreground">
                                    {stats(shown)}
                                </p>
                            </div>
                        </div>
                        {!shown.you && board?.canChallenge && (
                            <ChallengeButton
                                game={game}
                                gameId={gameId}
                                person={{ id: shown.userId, name: shown.name }}
                            />
                        )}
                    </DialogContent>
                )}
            </Dialog>
        </div>
    );
}
