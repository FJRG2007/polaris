"use client";

/** A chess match on screen: the board, what was taken, the moves and what each
 *  side may ask of the other. */

import { Button } from "@polaris/ui";
import { PieceIcon } from "./pieces";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { ChessSetup } from "./chess-setup";
import { ChessBoard } from "./chess-board";
import type { MatchProps } from "../match-view";
import { MoveList, PgnPanel } from "./move-list";
import { useEffect, useMemo, useState } from "react";
import * as game from "../../../lib/party/chess/game";
import * as board from "../../../lib/party/chess/board";
import type { Action } from "../../../lib/party/schema";

type ChessDo = Extract<Action, { type: "chess" }>["do"];

/** A move as the player points at it, and the pieces it may become. */
interface Pending {
    readonly from: number;
    readonly to: number;
}

/** Where a picked-up piece may go. Castling is offered on the rook it castles
 *  with, and on the king's own destination where no plain move goes there. */
function destinations(moves: readonly number[], from: number): Map<number, number[]> {
    const out = new Map<number, number[]>();
    const mine = moves.filter((move) => board.fromOf(move) === from);
    for (const move of mine) {
        const to = board.toOf(move);
        out.set(to, [...(out.get(to) ?? []), move]);
    }
    for (const move of mine) {
        if (board.flagOf(move) !== board.CASTLE) continue;
        const king = board.castleTargets(from, board.toOf(move)).king;
        if (king !== from && !out.has(king)) out.set(king, [move]);
    }
    return out;
}

function Taken({ pieces, color, lead }: { pieces: number[]; color: board.Color; lead: number }) {
    return (
        <p className="flex min-h-5 flex-wrap items-center text-xs">
            {pieces.map((kind, index) => (
                <PieceIcon key={index} kind={kind} color={color} className="-mr-1 h-5 w-5" />
            ))}
            {lead > 0 && <span className="ml-2 font-bold tabular-nums">+{lead}</span>}
        </p>
    );
}

export function ChessView(props: MatchProps) {
    const { view, send, shared, onTv, coach } = props;
    const t = useArcadeT();
    const state = view.chess;
    const plies = state?.moves.length ?? 0;
    const [selected, setSelected] = useState<{ square: number; ply: number } | null>(null);
    /** How many moves are shown, or null for the game as it stands. */
    const [looking, setLooking] = useState<number | null>(null);
    const [turned, setTurned] = useState(false);
    const [promoting, setPromoting] = useState<Pending | null>(null);
    const [premove, setPremove] = useState<Pending | null>(null);
    const [sure, setSure] = useState(false);
    const [exported, setExported] = useState(false);
    const [declined, setDeclined] = useState(false);
    const [help, setHelp] = useState(false);
    const shown = looking === null ? plies : Math.min(looking, plies);

    const position = useMemo(() => state && game.boardAt(state, shown), [state, shown]);
    const seat = view.you.seat;
    const playing = view.phase === "playing";
    // Two people on one device play whichever side is to move
    const side = shared ? view.turn : seat;
    const color: board.Color | null =
        state && side !== null ? (side === state.white ? 1 : -1) : null;
    const live = looking === null || looking >= plies;
    const mine = playing && live && side === view.turn;
    const waiting = playing && live && !shared && seat !== null && seat !== view.turn;
    const moves = useMemo(
        () => (position && mine ? board.legalMoves(position) : []),
        [position, mine]
    );

    const play = (move: number, promotion?: game.Promotion) => {
        setSelected(null);
        setPromoting(null);
        void send({
            type: "move",
            move: board.fromOf(move) * 64 + board.toOf(move),
            ...(promotion ? { promotion } : {})
        });
    };

    // A move named ahead is played as the turn comes, where it is still legal
    useEffect(() => {
        setDeclined(false);
        setSure(false);
        setPromoting(null);
        if (!playing) return setPremove(null);
        if (!premove || !state || seat !== view.turn) return;
        setPremove(null);
        const found = destinations(board.legalMoves(game.boardAt(state)), premove.from).get(
            premove.to
        )?.[0];
        // A pawn named ahead to the last rank becomes a queen
        if (found !== undefined) play(found, board.promotionOf(found) ? "q" : undefined);
    }, [plies, view.phase]);

    if (!state || !position) return null;

    const own = (square: number) =>
        color !== null && position.squares[square]! * color > 0 && (mine || waiting);
    const chosen = selected && selected.ply === shown ? selected.square : null;
    const reach = chosen === null ? new Map<number, number[]>() : destinations(moves, chosen);

    const attempt = (from: number, to: number) => {
        if (waiting) {
            setSelected(null);
            return setPremove({ from, to });
        }
        const found = destinations(moves, from).get(to);
        if (!found) return;
        if (found.length > 1) return setPromoting({ from, to });
        play(found[0]!);
    };
    const press = (square: number) => {
        setPromoting(null);
        if (waiting) setPremove(null);
        if (chosen !== null && square !== chosen && (reach.has(square) || (waiting && !own(square))))
            return attempt(chosen, square);
        setSelected(own(square) && square !== chosen ? { square, ply: shown } : null);
    };

    const last = state.moves[shown - 1];
    const castled = last !== undefined && board.flagOf(last) === board.CASTLE;
    const flip = (shared ? false : color === -1) !== turned;
    const lost = game.captured(state, shown);
    const balance = game.materialBalance(position);
    const bottom: board.Color = flip ? -1 : 1;
    const taken = (by: board.Color) => (
        <Taken
            pieces={by === 1 ? lost.black : lost.white}
            color={-by as board.Color}
            lead={balance * by}
        />
    );
    const act = async (what: ChessDo) => {
        setDeclined(false);
        setSure(false);
        // A move named ahead belongs to the game as it was
        setPremove(null);
        const other = seat === 0 ? 1 : 0;
        const taking = await send({ type: "chess", do: what });
        // The computer answers at once, so a refusal is its no
        if (taking === false && what === "offerDraw" && view.players[other]?.computer)
            setDeclined(true);
    };
    const name = (index: number) => view.players[index]?.name ?? "";
    const seated = shared || seat !== null;
    const offer = state.offer;
    const answering = offer && seated && (shared || offer.by !== seat);
    const computer = view.players.some((player) => player.computer);
    const names = [name(state.white), name(state.white === 0 ? 1 : 0)];

    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus {...props} />
            {view.phase === "over" && state.reason && (
                <p data-reason className="text-sm text-muted-foreground">
                    {t(`party.chess.reason.${state.reason}`)}
                </p>
            )}
            {!live && (
                <p role="status" className="text-sm text-muted-foreground">
                    {t("party.chess.looking")}
                </p>
            )}
            {answering && (
                <div
                    role="alert"
                    className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-sm font-medium"
                >
                    <span className="min-w-0 break-words">
                        {t(
                            offer.kind === "draw"
                                ? "party.chess.offersDraw"
                                : "party.chess.asksTakeback",
                            { name: name(offer.by) }
                        )}
                    </span>
                    <Button
                        size="sm"
                        data-cursor
                        onClick={() =>
                            void act(offer.kind === "draw" ? "acceptDraw" : "acceptTakeback")
                        }
                    >
                        {t("party.chess.accept")}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                            void act(offer.kind === "draw" ? "declineDraw" : "declineTakeback")
                        }
                    >
                        {t("party.chess.decline")}
                    </Button>
                </div>
            )}
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
                {offer && !answering && seated ? t("party.chess.offerSent") : ""}
                {declined && t("party.chess.drawDeclined")}
            </p>
            <div className="flex w-full min-w-0 flex-1 flex-col gap-3 lg:flex-row">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {taken(-bottom as board.Color)}
                    <ChessBoard
                        position={position}
                        ply={shown}
                        flip={flip}
                        movable={own}
                        press={press}
                        pick={(square) => setSelected({ square, ply: shown })}
                        drop={attempt}
                        marks={{
                            selected: chosen,
                            promoting: promoting?.to ?? null,
                            reach: new Set(reach.keys()),
                            last:
                                last === undefined ? [] : [board.fromOf(last), board.toOf(last)],
                            premove: premove ? [premove.from, premove.to] : [],
                            check: board.inCheck(position)
                                ? position.kings[position.turn === 1 ? 0 : 1]
                                : null,
                            glide:
                                last === undefined
                                    ? null
                                    : {
                                          from: board.fromOf(last),
                                          to: castled
                                              ? board.castleTargets(
                                                    board.fromOf(last),
                                                    board.toOf(last)
                                                ).king
                                              : board.toOf(last)
                                      }
                        }}
                    />
                    {taken(bottom)}
                    {promoting && color !== null && (
                        <div
                            role="group"
                            aria-label={t("party.chess.promote")}
                            className="flex flex-wrap items-center justify-center gap-1"
                        >
                            {(["q", "r", "b", "n"] as const).map((letter) => {
                                const kind = game.PROMOTIONS[letter];
                                const found = destinations(moves, promoting.from)
                                    .get(promoting.to)
                                    ?.find((move) => board.promotionOf(move) === kind);
                                const label = t(
                                    `party.chess.pieces.${color === 1 ? "w" : "b"}${kind}` as never
                                );
                                return (
                                    <Button
                                        key={letter}
                                        variant="outline"
                                        data-promote={letter}
                                        data-cursor={letter === "q" || undefined}
                                        aria-label={label}
                                        title={label}
                                        onClick={() => found !== undefined && play(found, letter)}
                                    >
                                        <PieceIcon kind={kind} color={color} className="h-8 w-8" />
                                    </Button>
                                );
                            })}
                            <Button variant="ghost" data-back onClick={() => setPromoting(null)}>
                                {t("party.cancel")}
                            </Button>
                        </div>
                    )}
                </div>
                <div className="flex w-full min-w-0 shrink-0 flex-col gap-2 lg:w-56">
                    <MoveList
                        san={state.san}
                        shown={shown}
                        show={(to) => setLooking(to >= plies ? null : to)}
                    />
                    <div className="flex flex-wrap justify-center gap-1">
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-pressed={turned}
                            onClick={() => setTurned((value) => !value)}
                        >
                            {t("party.chess.flip")}
                        </Button>
                        {playing && seated && !coach && (
                            <>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={
                                        Boolean(offer) ||
                                        !(shared
                                            ? state.moves.length
                                            : game.takebackPlies(state, seat!))
                                    }
                                    onClick={() => void act("askTakeback")}
                                >
                                    {t("party.chess.takeback")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={Boolean(offer)}
                                    onClick={() => void act("offerDraw")}
                                >
                                    {t("party.chess.offerDraw")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant={sure ? "danger" : "ghost"}
                                    onClick={() => (sure ? void act("resign") : setSure(true))}
                                >
                                    {sure ? t("party.chess.confirmResign") : t("party.chess.resign")}
                                </Button>
                            </>
                        )}
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-expanded={help}
                            onClick={() => setHelp((open) => !open)}
                        >
                            {t("party.howTo")}
                        </Button>
                        {!onTv && (
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-expanded={exported}
                                onClick={() => setExported((open) => !open)}
                            >
                                {t("party.chess.pgn")}
                            </Button>
                        )}
                    </div>
                    {exported && (
                        <PgnPanel
                            pgn={game.toPgn(state, {
                                white: names[0]!,
                                black: names[1]!,
                                winner: view.winner,
                                date: new Date()
                            })}
                        />
                    )}
                    {help && (
                        <p className="text-center text-sm text-muted-foreground">
                            {t("party.rules.chess")}
                        </p>
                    )}
                    <ChessSetup
                        rules={view.rules}
                        onChange={
                            view.phase === "over" && view.you.host
                                ? (rules) =>
                                      void send({
                                          type: "rules",
                                          rules: rules as Record<string, string>
                                      })
                                : undefined
                        }
                        options={computer ? ["variant", "clock", "strength"] : ["variant", "clock"]}
                    />
                </div>
            </div>
        </div>
    );
}
