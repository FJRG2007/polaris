"use client";

/**
 * A match on one device: taking turns, or against the computer. The screen runs
 * the same rules the server does, and hands the device over between players
 * where one must not see what the other holds.
 */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import * as ai from "../../lib/party/ai";
import { stampTurn } from "../../lib/party/turns";
import { timeoutTurn } from "../../lib/party/turn-timeout";
import type { ColorWish } from "../../lib/party/colors";
import type { HouseRules } from "../../lib/party/rules/options";
import { MatchBoard } from "./match-view";
import { useMatchSounds } from "../kit/match-sounds";
import * as engine from "../../lib/party/engine";
import { computerAction, thinkMs } from "../../lib/party/computer";
import { computerMove } from "./chess/computer-move";
import * as chessBoard from "../../lib/party/chess/board";
import { PROMOTIONS, type Promotion } from "../../lib/party/chess/game";
import type { ChessStrength } from "../../lib/party/chess/options";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Action, PartyKind, Quiz } from "../../lib/party/schema";

/** Games whose computers act on their own beat, not after each change: a
 *  person's quick presses would otherwise start their wait over each time. */
const keepsPace = (kind: PartyKind) => engine.isPuzzleKind(kind) || kind === "bingo";

/** What the last shot did, told while the device changes hands. */
function lastShot(match: engine.Match): "hit" | "miss" | "sunk" | null {
    const made = match.strike;
    if (match.phase !== "playing" || !made || made.weapon === "sonar") return null;
    return made.sank ? "sunk" : made.hit ? "hit" : "miss";
}

export interface LocalOptions {
    readonly kind: PartyKind;
    readonly names: readonly string[];
    readonly quiz?: Quiz;
    readonly rules?: HouseRules;
    /** The color the first player asked for. */
    readonly color?: ColorWish;
    /** The reader's language, where the deal depends on it. */
    readonly locale?: string;
    /** Set where every seat but the first is the computer's. */
    readonly level?: ai.Level;
    /** Told whether the match has ended, so leaving it can skip the question. */
    readonly onOver?: (over: boolean) => void;
}

function begin({ kind, names, quiz, level, rules, color, locale }: LocalOptions): engine.Match {
    let match = engine.createMatch(kind, {
        quiz,
        // Bingo cards are all face up, and each player presses for their own
        turns: kind === "quiz" || kind === "bingo",
        rules,
        locale,
        drawColors: level !== undefined
    });
    for (const [index, name] of names.entries()) {
        const computer = level !== undefined && index > 0;
        const player = { id: String(index), name, computer, color: index ? undefined : color };
        match = engine.joinMatch(match, player) ?? match;
    }
    if (kind !== "quiz" && !(kind === "bingo" && match.phase === "lobby")) return match;
    return (
        engine.act(match, { host: true, playerId: null }, { type: "start" }, Date.now()) ?? match
    );
}

/** The match after an action by whoever holds the device. In chess either side
 *  may answer an offer, and a takeback between two people at one device is the
 *  last move undone at once. */
function apply(match: engine.Match, action: Action, computer: boolean): engine.Match {
    const as = (current: engine.Match, seat: number, what: Action) =>
        engine.act(
            current,
            { host: true, playerId: current.players[seat]?.id ?? null },
            what,
            Date.now()
        ) ?? current;
    const due = seatDue(match, computer);
    // Against the computer the device is the first player's alone
    if (action.type === "bingo" && computer) return as(match, 0, { ...action, seat: 0 });
    if (action.type !== "chess" || computer) return as(match, due, action);
    const offer = match.chess?.offer;
    if (offer && action.do !== "resign") return as(match, offer.by === 0 ? 1 : 0, action);
    if (action.do !== "askTakeback") return as(match, due, action);
    const asked = as(match, due === 0 ? 1 : 0, action);
    return as(asked, due, { type: "chess", do: "acceptTakeback" });
}

/** Whose hands the device is in: the player due to act. */
function seatDue(match: engine.Match, computer: boolean): number {
    if (computer) return 0;
    if (match.kind === "quiz") return match.answering;
    if (match.race) return match.race.turn;
    const cards = match.shed ?? match.brisca ?? match.chinchon;
    if (cards) return cards.turn;
    if (match.memory) return match.memory.turn;
    if (match.mines) return match.mines.turn;
    if (match.word) return match.word.turn;
    if (match.reaction) return match.reaction.turn;
    if (match.dominoes) return match.dominoes.turn;
    if (match.bingo) return 0;
    if (match.phase === "placing") return match.fleets[0] ? 1 : 0;
    return match.turn;
}

export function LocalMatch(options: LocalOptions) {
    const t = useArcadeT();
    const [match, setMatch] = useState(() => begin(options));
    const computer = options.level !== undefined;
    const due = seatDue(match, computer);
    const table = match.shed ?? match.brisca ?? match.chinchon;
    // Ships and cards are hidden between players, so each asks for the device
    const hidden =
        !computer &&
        ((match.kind === "sea" && (match.phase === "placing" || match.phase === "playing")) ||
            (match.phase === "playing" && match.dominoes?.step === "play") ||
            (match.phase === "playing" && table !== null && table.step !== "scored"));
    const [holder, setHolder] = useState<number | null>(hidden ? null : due);
    const player = match.players[due];
    // Between rounds nobody holds the cards, so the next hand asks for its owner
    const dealtOut =
        (table !== null && (table.step === "scored" || match.phase === "over")) ||
        (match.dominoes !== null &&
            (match.dominoes.step === "scored" || match.phase === "over"));
    useEffect(() => {
        if (dealtOut && !computer) setHolder(null);
    }, [dealtOut, computer]);

    // Read by `send`, which says whether chess took an action
    const latest = useRef(match);
    latest.current = match;
    const send = useCallback(
        (action: Action) => {
            if (action.type === "chess") {
                const next = apply(latest.current, action, computer);
                if (next === latest.current) return Promise.resolve(false);
                latest.current = next;
                setMatch(next);
                return Promise.resolve(true);
            }
            setMatch((current) => apply(current, action, computer));
        },
        [computer]
    );

    const searching =
        computer && match.kind === "chess" && match.phase === "playing" && match.turn === 1;
    useEffect(() => {
        if (!searching || !match.chess) return;
        const state = match.chess;
        return computerMove(state, match.rules.strength as ChessStrength, (found) => {
            if (found === null) return;
            const promotion = (Object.keys(PROMOTIONS) as Promotion[]).find(
                (letter) => PROMOTIONS[letter] === chessBoard.promotionOf(found)
            );
            setMatch(
                (current) =>
                    engine.act(
                        current,
                        { host: false, playerId: "1" },
                        {
                            type: "move",
                            move: chessBoard.fromOf(found) * 64 + chessBoard.toOf(found),
                            ...(promotion ? { promotion } : {})
                        },
                        Date.now()
                    ) ?? current
            );
        });
    }, [searching, match.chess]);

    // A seat that missed too many turns is the computer's, even between people
    const taken = match.players.some((each) => each.computer);
    useEffect(() => {
        if ((options.level === undefined && !taken) || keepsPace(match.kind)) return;
        const level = options.level ?? "easy";
        // Any computer seat with something to do: a card may be thrown out of turn
        const found = match.players
            .map((each, seat) => ({
                seat,
                action: each.computer ? computerAction(match, seat, level) : null
            }))
            .find((each) => each.action !== null);
        if (!found?.action) return;
        const { seat, action } = found;
        const timer = setTimeout(() => {
            const actor = { host: false, playerId: String(seat) };
            setMatch((current) => engine.act(current, actor, action, Date.now()) ?? current);
        }, thinkMs(match, level));
        return () => clearTimeout(timer);
    }, [match, options.level, taken]);

    useEffect(() => {
        const { kind, level } = options;
        if (level === undefined || !keepsPace(kind)) return;
        const timer = setInterval(() => {
            setMatch((current) => {
                for (const [seat, player] of current.players.entries()) {
                    if (!player.computer) continue;
                    const action = computerAction(current, seat, level);
                    if (!action) continue;
                    const actor = { host: false, playerId: String(seat) };
                    const next = engine.act(current, actor, action, Date.now());
                    if (next) current = next;
                }
                return current;
            });
        // A signal is answered soon after it shows, so it is looked at often
        }, kind === "reaction" ? 100 : thinkMs({ kind, shed: null }, level));
        return () => clearInterval(timer);
    }, [options.kind, options.level]);

    // The pass screen is not the turn: its time starts once the device is taken
    const passing = !computer && hidden && holder !== due;
    useEffect(() => {
        const { turnDue } = match;
        if (turnDue === null || passing) return;
        const timer = setTimeout(
            () => setMatch((current) => timeoutTurn(current, Date.now()) ?? current),
            Math.max(0, turnDue - Date.now())
        );
        return () => clearTimeout(timer);
    }, [match.turnDue, passing]);

    useEffect(() => {
        const { deadline } = match;
        if (deadline === null) return;
        let timer: ReturnType<typeof setTimeout>;
        const arm = () => {
            timer = setTimeout(
                () => {
                    const now = Date.now();
                    // Fired early, or the clock was set back: the time is not up yet
                    if (now < deadline) return arm();
                    setMatch((current) => engine.tick(current, now) ?? current);
                },
                Math.max(0, deadline - Date.now())
            );
        };
        arm();
        return () => clearTimeout(timer);
    }, [match.deadline]);

    const actor = { host: true, playerId: player?.id ?? null };
    // Once a question closes the screen belongs to the whole room
    // Nobody holds a computer's cards
    const viewer =
        (match.kind === "quiz" && match.phase !== "question") ||
        (!computer && hidden && player?.computer)
            ? null
            : actor.playerId;
    const view = useMemo(
        () => engine.viewFor(match, { host: true, playerId: viewer }, Date.now()),
        [match, viewer]
    );
    useMatchSounds(view, !computer);
    const over = match.phase === "over";
    const { onOver } = options;
    useEffect(() => onOver?.(over), [over, onOver]);

    const quizTurn = match.kind === "quiz" && match.phase === "question" && match.deadline === null;
    if (player && !player.computer && (quizTurn || (hidden && holder !== due))) {
        const shot = lastShot(match);
        return (
            <div
                key={due}
                className="kit-rise m-auto flex flex-col items-center gap-4 py-8 text-center"
            >
                {shot && <p className="text-3xl font-bold capitalize">{t(`party.${shot}`)}</p>}
                <p className="max-w-full break-words text-xl font-semibold" aria-live="polite">
                    {t("party.passTo", { name: player.name })}
                </p>
                <Button
                    size="lg"
                    data-cursor
                    onClick={() => {
                        setHolder(due);
                        setMatch((current) => {
                            const next = { ...current, turnKey: null };
                            stampTurn(next, Date.now());
                            return next;
                        });
                        if (quizTurn) send({ type: "ready" });
                    }}
                >
                    {t("party.ready")}
                </Button>
            </div>
        );
    }

    return <MatchBoard view={view} send={send} shared={!computer} />;
}
