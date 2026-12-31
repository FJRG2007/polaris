"use client";

/**
 * The board classics on screen: one view for all of them. Each game brings its
 * art and the places that can be pressed (`board/`); pressing, focus, preview,
 * fitting and what is said under the players are the same everywhere.
 */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { BoardStatus } from "./status";
import { useTone } from "../kit/tones";
import { dotsArt } from "./board/dots-art";
import { BoardBox } from "../kit/board-box";
import type { BoardArt } from "./board/scene";
import type { MatchProps } from "./match-view";
import { gomokuArt } from "./board/gomoku-art";
import { mancalaArt } from "./board/mancala-art";
import { reversiArt } from "./board/reversi-art";
import { checkersArt } from "./board/checkers-art";
import { RULES } from "../../lib/party/boards/rules";
import { isJump } from "../../lib/party/boards/checkers";
import type { BoardKind, Position } from "../../lib/party/boards/types";

const ART: Readonly<Record<BoardKind, BoardArt>> = {
    gomoku: gomokuArt,
    reversi: reversiArt,
    checkers: checkersArt,
    dots: dotsArt,
    mancala: mancalaArt
};

/** The boards' own movements. Named like the kit's, so whoever asked for less
 *  motion gets none of these either. */
const CSS = `
@keyframes kit-place { 0% { opacity: 0; transform: scale(1.5) } 70% { opacity: 1; transform: scale(.92) } 100% { opacity: 1; transform: scale(1) } }
@keyframes kit-turn-away { 0% { opacity: 1; transform: scaleX(1) } 49% { opacity: 1; transform: scaleX(.06) } 50%, 100% { opacity: 0; transform: scaleX(.06) } }
@keyframes kit-turn-in { 0%, 49% { opacity: 0; transform: scaleX(.06) } 50% { opacity: 1; transform: scaleX(.06) } 100% { opacity: 1; transform: scaleX(1) } }
@keyframes kit-glide { from { transform: translate(var(--kit-dx), var(--kit-dy)) } to { transform: none } }
@keyframes kit-vanish { 0% { opacity: 1; transform: scale(1) } 100% { opacity: 0; transform: scale(.2) } }
.kit-place { animation: kit-place .35s ease-out both }
.kit-turn-away { animation: kit-turn-away .55s linear .15s both }
.kit-turn-in { animation: kit-turn-in .55s linear .15s both }
.kit-glide { animation: kit-glide .35s ease-in-out both }
.kit-vanish { animation: kit-vanish .55s ease-in .2s both }
@media (prefers-reduced-motion: reduce) { .kit-turn-away, .kit-vanish { display: none } }
`;

const CONTROL =
    "absolute min-w-0 rounded-md bg-transparent p-0 outline-none focus-visible:ring-4 focus-visible:ring-white";

/** What the players should know beyond whose turn it is. */
function notice(view: MatchProps["view"], position: Position, mine: boolean) {
    const name = (seat: number) => view.players[seat]?.name ?? "";
    if (view.phase !== "playing") return null;
    if (position.skipped !== null)
        return { key: "party.noMoves", values: { name: name(position.skipped) } };
    if (view.kind === "checkers" && mine) {
        if (position.chain !== null) return { key: "party.keepJumping" };
        const forced = position.rules.forcedCapture !== false;
        if (forced && RULES.checkers.moves(position).some((move) => isJump(position.cells, move)))
            return { key: "party.mustCapture" };
    }
    // Closing a box, or ending in the store, plays again
    const again =
        (view.kind === "dots" && position.streak > 0) ||
        (view.kind === "mancala" &&
            position.from !== null &&
            (position.from < 7 ? 0 : 1) === position.turn);
    return again ? { key: "party.playsAgain", values: { name: name(position.turn) } } : null;
}

function Board({ view, send, shared, position }: MatchProps & { position: Position }) {
    const t = useArcadeT();
    const kind = view.kind as BoardKind;
    const [aimed, setAimed] = useState<number | null>(null);
    // What was picked up, and on which turn: a move made puts it down
    const [held, setHeld] = useState<{ cell: number; ply: number } | null>(null);
    const [help, setHelp] = useState(false);
    const art = ART[kind];
    const tone = useTone();
    const mine = view.phase === "playing" && view.you.seat === position.turn;
    const moves = mine ? RULES[kind].moves(position) : [];
    const scene = art.scene({
        position,
        flip: !shared && view.you.seat === 1,
        selected: position.chain ?? (held?.ply === position.ply ? held.cell : null),
        aimed,
        moves,
        names: view.players.map((player) => player.name),
        tone,
        t: t as never
    });
    const said = notice(view, position, mine);
    const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

    return (
        <>
            <style>{CSS}</style>
            <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
                {view.players.map((player, seat) => (
                    <span key={player.id} className="flex min-w-0 max-w-full items-center gap-1.5">
                        <svg viewBox="0 0 100 100" aria-hidden className="h-5 w-5 shrink-0">
                            {art.mark(seat as 0 | 1)}
                        </svg>
                        <span className="max-w-[10rem] truncate" title={player.name}>
                            {player.name}
                        </span>
                        {art.count && (
                            <span
                                className="shrink-0 font-bold tabular-nums"
                                aria-label={t("party.count", {
                                    name: player.name,
                                    count: art.count(position, seat as 0 | 1)
                                })}
                            >
                                {art.count(position, seat as 0 | 1)}
                            </span>
                        )}
                    </span>
                ))}
                <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={help}
                    onClick={() => setHelp((open) => !open)}
                >
                    {t("party.howTo")}
                </Button>
            </div>
            {help && (
                <p className="max-w-xl text-center text-sm text-muted-foreground">
                    {t(`party.rules.${kind}`)}
                </p>
            )}
            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {said && t(said.key as "party.noMoves", said.values as never)}
            </p>
            <BoardBox ratio={scene.width / scene.height}>
                <svg
                    viewBox={`0 0 ${scene.width} ${scene.height}`}
                    aria-hidden
                    className="block h-full w-full"
                >
                    {scene.art}
                </svg>
                <div role="group" aria-label={t("party.board")} className="absolute inset-0">
                    {scene.targets.map((target) => {
                        const open = target.move !== undefined || target.select !== undefined;
                        return (
                            <button
                                key={target.id}
                                type="button"
                                data-quiet
                                data-cursor={target.cursor || undefined}
                                data-target={target.id}
                                // Never `disabled`: a gamepad's focus would be lost with it
                                aria-disabled={!open}
                                aria-pressed={target.selected || undefined}
                                aria-label={target.label}
                                onClick={() => {
                                    if (target.move !== undefined)
                                        void send({ type: "move", move: target.move });
                                    else if (target.select !== undefined)
                                        setHeld({ cell: target.select, ply: position.ply });
                                }}
                                onPointerEnter={() => setAimed(target.id)}
                                onPointerLeave={() => setAimed(null)}
                                onFocus={() => setAimed(target.id)}
                                onBlur={() => setAimed(null)}
                                className={`${CONTROL} ${open ? "cursor-pointer hover:bg-white/10" : ""}`}
                                style={{
                                    left: percent(target.x, scene.width),
                                    top: percent(target.y, scene.height),
                                    width: percent(target.width, scene.width),
                                    height: percent(target.height, scene.height)
                                }}
                            />
                        );
                    })}
                </div>
            </BoardBox>
        </>
    );
}

export function BoardView(props: MatchProps) {
    const { position } = props.view;
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus {...props} />
            {position && <Board {...props} position={position} />}
        </div>
    );
}
