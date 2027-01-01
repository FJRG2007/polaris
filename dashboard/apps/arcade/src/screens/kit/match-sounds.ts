"use client";

/** What a change in a match sounds like, read from two views of it. */

import { useEffect, useRef } from "react";
import { playSound, type Sfx } from "./audio";
import type { MatchView } from "../../lib/party/engine";
import type { RaceEvent } from "../../lib/party/race/types";
import type { ShedEvent } from "../../lib/party/shed/game";

const CARD_SOUNDS: Partial<Record<ShedEvent, Sfx>> = {
    deal: "sow",
    play: "place",
    jump: "capture",
    draw: "flip",
    reshuffle: "sow",
    penalty: "miss",
    catch: "check",
    call: "box",
    bluff: "miss",
    honest: "miss",
    swap: "castle",
    rotate: "castle"
};

const SPANISH_SOUNDS: Readonly<Record<string, Sfx>> = {
    deal: "sow",
    play: "place",
    trick: "box",
    draw: "flip",
    take: "move",
    reshuffle: "sow",
    swap: "castle",
    sing: "check",
    close: "capture",
    clean: "box",
    out: "miss"
};

const RACE_SOUNDS: Partial<Record<RaceEvent, Sfx>> = {
    roll: "dice",
    move: "place",
    leave: "join",
    capture: "capture",
    home: "box",
    goose: "flip",
    bridge: "flip",
    dice: "flip",
    penalty: "miss",
    inn: "miss",
    well: "drop",
    maze: "miss",
    prison: "miss",
    death: "sink"
};

const PUZZLE_SOUNDS: Readonly<Record<string, Sfx>> = {
    flip: "flip",
    match: "box",
    miss: "miss",
    peek: "sonar",
    shuffle: "dice",
    freeze: "sink",
    open: "place",
    mark: "move",
    boom: "bomb",
    guess: "flip",
    solve: "box",
    armed: "move",
    tap: "place",
    foul: "miss",
    ball: "drop",
    line: "box",
    two: "box",
    house: "check",
    pattern: "check",
    false: "miss",
    lay: "place",
    draw: "flip",
    pass: "miss",
    out: "box",
    locked: "sink"
};

const taken = (view: MatchView) => view.board.filter((cell) => cell !== null).length;

/** The weapon, then what it did. */
function strike(prev: MatchView, next: MatchView): Sfx[] {
    const made = next.strike;
    if (!made || made.seq === prev.strike?.seq) return [];
    if (made.weapon === "sonar") return ["sonar"];
    const outcome: Sfx = made.sank ? "sink" : made.hit ? "hit" : "miss";
    if (made.weapon === "shot") return [outcome];
    return [made.weapon === "torpedo" ? "torpedo" : "bomb", outcome];
}

/** How a finished game sounds to this viewer. A screen shared by the players,
 *  or one that only watches, celebrates whoever won. */
function ending(view: MatchView, shared: boolean): Sfx {
    if (view.kind === "quiz" || view.kind === "trivia") return "win";
    const winners =
        view.memory?.winners ??
        view.mines?.winners ??
        view.word?.winners ??
        view.reaction?.winners;
    if (view.draw?.winners) {
        const mine = view.players.findIndex((player) => player.id === view.you.playerId);
        return shared || mine < 0 || view.draw.winners.includes(mine) ? "win" : "lose";
    }
    const winners = view.memory?.winners ?? view.mines?.winners;
        view.bingo?.winners ??
        view.dominoes?.winners;
    if (winners) {
        const mine = view.players.findIndex((player) => player.id === view.you.playerId);
        if (!winners.length) return "lose";
        return shared || mine < 0 || winners.includes(mine) ? "win" : "lose";
    }
    if (view.winner === "draw") return "draw";
    const table = view.brisca ?? view.chinchon;
    if (table) {
        const mine = view.players.findIndex((player) => player.id === view.you.playerId);
        const winners = view.brisca?.winners ?? [table.winner];
        return shared || mine < 0 || winners.includes(mine) ? "win" : "lose";
    }
    if (view.shed) {
        const mine = view.players.findIndex((player) => player.id === view.you.playerId);
        return shared || mine < 0 || mine === view.shed.winner ? "win" : "lose";
    }
    if (view.race) {
        const mine = view.players.findIndex((player) => player.id === view.you.playerId);
        return shared || mine < 0 || mine === view.race.winner ? "win" : "lose";
    }
    return shared || view.you.seat === null || view.you.seat === view.winner ? "win" : "lose";
}

/** A drawing game: a new turn, the word taken and each right guess. */
function drawing(
    prev: NonNullable<MatchView["draw"]>,
    next: NonNullable<MatchView["draw"]>,
    playerId: string | null
): Sfx[] {
    if (next.turn !== prev.turn) return ["move"];
    const fresh = Object.keys(next.guessed).filter((id) => !(id in prev.guessed));
    if (fresh.length) return [playerId !== null && fresh.includes(playerId) ? "win" : "place"];
    return next.stage === "drawing" && prev.stage === "choosing" ? ["join"] : [];
}

export function soundsFor(prev: MatchView, next: MatchView, shared = false): Sfx[] {
    const sounds: Sfx[] = [];
    if (next.playerCount > prev.playerCount) sounds.push("join");
    if (taken(next) > taken(prev)) sounds.push(next.kind === "four" ? "drop" : "place");
    const made = next.position;
    if (made?.event && prev.position && made.ply > prev.position.ply)
        sounds.push(made.event === "move" ? "place" : made.event);
    sounds.push(...strike(prev, next));
    const lastOf = (view: MatchView) =>
        view.memory?.last ?? view.mines?.last ?? view.word?.last ?? view.reaction?.last;
    const puzzle = lastOf(next);
    if (puzzle && puzzle.seq !== lastOf(prev)?.seq)
    if (next.draw && prev.draw) sounds.push(...drawing(prev.draw, next.draw, next.you.playerId));
    const puzzle = next.memory?.last ?? next.mines?.last;
    if (puzzle && puzzle.seq !== (prev.memory?.last ?? prev.mines?.last)?.seq)
        view.memory?.last ?? view.mines?.last ?? view.bingo?.last ?? view.dominoes?.last;
    const puzzle = lastOf(next);
    if (puzzle && puzzle.seq !== lastOf(prev)?.seq)
        sounds.push(PUZZLE_SOUNDS[puzzle.event]!);
    if (next.race && prev.race && next.race.ply > prev.race.ply)
        for (const event of next.race.events) {
            const sound = RACE_SOUNDS[event];
            if (sound) sounds.push(sound);
        }
    if (next.shed && prev.shed && next.shed.ply > prev.shed.ply)
        for (const event of next.shed.events) {
            const sound = CARD_SOUNDS[event];
            if (sound) sounds.push(sound);
        }
    const table = next.brisca ?? next.chinchon;
    const before = prev.brisca ?? prev.chinchon;
    if (table && before && table.ply > before.ply)
        for (const event of table.events) {
            const sound = SPANISH_SOUNDS[event];
            if (sound) sounds.push(sound);
        }
    const notation = next.chess?.san;
    if (notation && prev.chess && notation.length > prev.chess.san.length) {
        const move = notation[notation.length - 1]!;
        sounds.push(
            /[+#]$/.test(move)
                ? "check"
                : move.startsWith("O-O")
                  ? "castle"
                  : move.includes("x")
                    ? "capture"
                    : "place"
        );
    }
    if (next.sides?.some((side, seat) => side.ready && !prev.sides?.[seat]?.ready))
        sounds.push("place");
    if (next.phase === "over") {
        if (prev.phase !== "over") sounds.push(ending(next, shared));
        return sounds;
    }
    if (next.phase === "question" && next.question && prev.question?.index !== next.question.index)
        sounds.push("move");
    if (next.phase === "reveal" && prev.phase === "question") {
        const { playerId, choice } = next.you;
        if (playerId === null || next.turns) sounds.push("place");
        else
            sounds.push(
                choice !== null && next.question?.correct?.includes(choice) ? "win" : "miss"
            );
    }
    return sounds;
}

export function useMatchSounds(view: MatchView | null, shared = false): void {
    const last = useRef<MatchView | null>(null);
    useEffect(() => {
        const prev = last.current;
        last.current = view;
        if (prev && view && prev !== view)
            for (const sound of soundsFor(prev, view, shared)) playSound(sound);
    }, [view, shared]);
}
