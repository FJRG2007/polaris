"use client";

/** What a change in a match sounds like, read from two views of it. */

import { useEffect, useRef } from "react";
import { playSound, type Sfx } from "./audio";
import type { MatchView } from "../../lib/party/engine";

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
    if (view.kind === "quiz") return "win";
    if (view.winner === "draw") return "draw";
    return shared || view.you.seat === null || view.you.seat === view.winner ? "win" : "lose";
}

export function soundsFor(prev: MatchView, next: MatchView, shared = false): Sfx[] {
    const sounds: Sfx[] = [];
    if (next.playerCount > prev.playerCount) sounds.push("join");
    if (taken(next) > taken(prev)) sounds.push(next.kind === "four" ? "drop" : "place");
    const made = next.position;
    if (made?.event && prev.position && made.ply > prev.position.ply)
        sounds.push(made.event === "move" ? "place" : made.event);
    sounds.push(...strike(prev, next));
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
