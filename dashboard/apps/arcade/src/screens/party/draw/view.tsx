"use client";

/** A drawing game as one viewer sees it: the word, the canvas and the scores. */

import { useState } from "react";
import { useInk } from "./use-ink";
import { useArcadeT } from "../../i18n";
import { Button, cn } from "@polaris/ui";
import { Countdown } from "../quiz-view";
import { Confetti } from "../../kit/celebrate";
import { avatarColor } from "../../kit/palette";
import type { MatchProps } from "../match-view";
import { Avatar } from "../../kit/player-header";
import { DrawingCanvas, type Pen } from "./canvas";
import { GameOverBanner } from "../../kit/game-over-banner";
import type { InkChange } from "../../../lib/party/draw/ink";
import { INK_COLORS, INK_SIZES } from "../../../lib/party/draw/ink";
import { Brush, Check, Eraser, PaintBucket, Trash2, Undo2 } from "lucide-react";
import { wordCategory, wordLanguage, wordText } from "../../../lib/party/draw/words";

/** The canvas takes the room there is, and never more than the window shows. */
const FIT = { maxWidth: "max(16rem, calc((100cqh - 17rem) * 4 / 3))" };

function useWord() {
    // The messages name their own language, so the words follow them
    const language = wordLanguage(useArcadeT()("party.drawing.wordLanguage"));
    return { language, say: (ref: string) => wordText(ref, language) };
}

function Tools({
    pen,
    setPen,
    ink,
    empty
}: {
    pen: Pen & { eraser: boolean };
    setPen: (pen: Pen & { eraser: boolean }) => void;
    ink: (change: InkChange) => void;
    empty: boolean;
}) {
    const t = useArcadeT();
    const tools = [
        { id: "pen", icon: Brush, on: !pen.fill && !pen.eraser, set: { fill: false, eraser: false } },
        { id: "fill", icon: PaintBucket, on: pen.fill, set: { fill: true, eraser: false } },
        { id: "eraser", icon: Eraser, on: pen.eraser, set: { fill: false, eraser: true } }
    ] as const;
    return (
        <div className="flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <div className="flex gap-1">
                {tools.map(({ id, icon: Icon, on, set }) => (
                    <Button
                        key={id}
                        size="sm"
                        variant={on ? "primary" : "outline"}
                        aria-pressed={on}
                        data-action={`tool-${id}`}
                        aria-label={t(`party.drawing.tools.${id}`)}
                        title={t(`party.drawing.tools.${id}`)}
                        onClick={() => setPen({ ...pen, ...set })}
                    >
                        <Icon className="h-4 w-4" aria-hidden />
                    </Button>
                ))}
                {(["undo", "clear"] as const).map((id) => {
                    const Icon = id === "undo" ? Undo2 : Trash2;
                    return (
                        <Button
                            key={id}
                            size="sm"
                            variant="outline"
                            data-action={id}
                            disabled={empty}
                            aria-label={t(`party.drawing.tools.${id}`)}
                            title={t(`party.drawing.tools.${id}`)}
                            onClick={() => ink({ do: id })}
                        >
                            <Icon className="h-4 w-4" aria-hidden />
                        </Button>
                    );
                })}
            </div>
            <div className="flex gap-1">
                {INK_SIZES.map((width, size) => (
                    <Button
                        key={width}
                        size="sm"
                        variant={size === pen.size ? "primary" : "outline"}
                        aria-pressed={size === pen.size}
                        aria-label={t("party.drawing.size", { number: size + 1 })}
                        title={t("party.drawing.size", { number: size + 1 })}
                        onClick={() => setPen({ ...pen, size })}
                    >
                        <span
                            aria-hidden
                            className="block rounded-full bg-current"
                            style={{ width: 4 + size * 4, height: 4 + size * 4 }}
                        />
                    </Button>
                ))}
            </div>
            <div className="flex max-w-full flex-wrap justify-center gap-1">
                {INK_COLORS.slice(1).map((hex, index) => {
                    const color = index + 1;
                    const on = pen.color === color && !pen.eraser;
                    return (
                        <button
                            key={hex}
                            type="button"
                            data-color={color}
                            aria-pressed={on}
                            aria-label={t(`party.drawing.colors.${color}` as never)}
                            title={t(`party.drawing.colors.${color}` as never)}
                            onClick={() => setPen({ ...pen, color, eraser: false })}
                            className={cn(
                                "h-8 w-8 rounded-full border-2 border-border transition-transform motion-reduce:transition-none",
                                on && "scale-110 ring-2 ring-primary ring-offset-2 ring-offset-background"
                            )}
                            style={{ background: hex }}
                        />
                    );
                })}
            </div>
        </div>
    );
}

/** The word, its blanks, or who is choosing it. */
function Headline({ view }: Pick<MatchProps, "view">) {
    const t = useArcadeT();
    const { language, say } = useWord();
    const draw = view.draw!;
    const drawer = view.players.find((each) => each.id === draw.drawer)?.name ?? "";
    const drawing = view.you.playerId === draw.drawer;
    const mask = draw.mask?.[language];
    const category = draw.word ? wordCategory(draw.word) : null;
    return (
        <div aria-live="polite" className="flex min-w-0 max-w-full flex-col items-center text-center">
            <p className="max-w-full truncate text-sm text-muted-foreground">
                {t("party.drawing.turn", { cycle: draw.cycle, rounds: draw.rounds })}
                {" - "}
                {drawing ? t("party.drawing.youDraw") : t("party.drawing.draws", { name: drawer })}
            </p>
            {draw.stage === "choosing" ? (
                <p className="kit-bob text-lg">{t("party.drawing.choosing")}</p>
            ) : (
                <p
                    key={`${draw.turn}-${draw.stage}-${mask ?? ""}`}
                    data-word
                    className="kit-pop max-w-full whitespace-pre-wrap break-words text-2xl font-black sm:text-4xl"
                >
                    {draw.word ? (
                        say(draw.word)
                    ) : (
                        <span aria-label={mask} className="tracking-[0.25em]">
                            {mask}
                        </span>
                    )}
                </p>
            )}
            {category && draw.stage === "drawing" && (
                <p className="text-sm text-muted-foreground">
                    {t(`party.drawing.categories.${category}`)}
                </p>
            )}
            {draw.stage === "drawing" && view.you.playerId !== null && !drawing && (
                <p className="text-sm">
                    {view.you.playerId in draw.guessed
                        ? t("party.drawing.gotIt", { points: draw.guessed[view.you.playerId]! })
                        : t("party.drawing.typeGuess")}
                </p>
            )}
        </div>
    );
}

function Scores({ view }: Pick<MatchProps, "view">) {
    const t = useArcadeT();
    const draw = view.draw!;
    const ranked = [...view.players].sort((a, b) => b.score - a.score);
    return (
        <ol className="flex max-w-full flex-wrap justify-center gap-2">
            {ranked.map((player) => {
                const got = player.id in draw.guessed;
                return (
                    <li
                        key={player.id}
                        className={cn(
                            "flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-muted py-1 pl-1 pr-3",
                            got && "kit-pop border-success bg-success/15"
                        )}
                    >
                        <Avatar name={player.name} className="h-8 w-8 text-sm" />
                        <span className="min-w-0 truncate" title={player.name}>
                            {player.name}
                        </span>
                        {player.id === draw.drawer && draw.stage !== "over" && (
                            <Brush className="h-4 w-4 shrink-0" aria-hidden />
                        )}
                        {got && (
                            <Check
                                className="h-4 w-4 shrink-0 text-success"
                                aria-label={t("party.drawing.guessed")}
                            />
                        )}
                        <span className="font-bold tabular-nums">{player.score}</span>
                    </li>
                );
            })}
        </ol>
    );
}

function Ending({ view, send }: Pick<MatchProps, "view" | "send">) {
    const t = useArcadeT();
    const winners = view.draw!.winners!.flatMap((seat) => view.players[seat] ?? []);
    const [first] = winners;
    const you = view.you.playerId;
    const won = winners.some((each) => each.id === you);
    const shared = winners.length > 1;
    return (
        <div className="m-auto flex w-full min-w-0 flex-col items-center gap-4">
            {(won || you === null) && <Confetti />}
            <GameOverBanner
                outcome={shared ? "draw" : you === null ? "winner" : won ? "won" : "lost"}
                title={
                    shared
                        ? t("party.draw")
                        : won
                          ? t("party.youWin")
                          : t("party.wins", { name: first?.name ?? "" })
                }
                line={t("party.drawing.final")}
                winner={shared ? undefined : first?.name}
                color={first ? avatarColor(first.name) : undefined}
            >
                {(you !== null || view.you.host) && (
                    <Button size="lg" onClick={() => void send({ type: "rematch" })}>
                        {t("party.again")}
                    </Button>
                )}
            </GameOverBanner>
            <Scores view={view} />
        </div>
    );
}

export function DrawBoard({ view, send }: Pick<MatchProps, "view" | "send">) {
    const t = useArcadeT();
    const { say } = useWord();
    const draw = view.draw!;
    const [pen, setPen] = useState({ color: 1, size: 1, fill: false, eraser: false });
    const { ops, ink } = useInk(draw.turn, draw.ops, send);
    if (draw.stage === "over") return <Ending view={view} send={send} />;
    const drawing = view.you.playerId !== null && view.you.playerId === draw.drawer;
    const painting = drawing && draw.stage === "drawing";
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {draw.remainingMs !== null && draw.stage !== "reveal" && (
                <Countdown
                    key={`${draw.turn}-${draw.stage}`}
                    remainingMs={draw.remainingMs}
                    seconds={draw.seconds}
                />
            )}
            <Headline view={view} />
            {draw.choices && (
                <div
                    role="group"
                    aria-label={t("party.drawing.pick")}
                    className="flex max-w-full flex-wrap justify-center gap-2"
                >
                    {draw.choices.map((word, choice) => (
                        <Button
                            key={word}
                            size="lg"
                            data-choice={choice}
                            className="kit-rise max-w-full"
                            style={{ animationDelay: `${choice * 70}ms` }}
                            onClick={() => void send({ type: "pick", choice })}
                        >
                            <span className="truncate">{say(word)}</span>
                        </Button>
                    ))}
                </div>
            )}
            {draw.stage !== "choosing" && (
                <div className="w-full min-w-0" style={FIT}>
                    <DrawingCanvas
                        ops={ops}
                        pen={{
                            color: pen.eraser ? 0 : pen.color,
                            size: pen.size,
                            fill: pen.fill
                        }}
                        onInk={painting ? ink : undefined}
                    />
                </div>
            )}
            {painting && <Tools pen={pen} setPen={setPen} ink={ink} empty={!ops.length} />}
            <Scores view={view} />
        </div>
    );
}
