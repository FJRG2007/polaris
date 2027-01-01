"use client";

/**
 * The drawer's side of the canvas: a change shows at once here and is sent on,
 * the points made while the last message is on its way going as one.
 */

import type { MatchProps } from "../match-view";
import { useEffect, useRef, useState } from "react";
import type { InkChange, InkOp } from "../../../lib/party/draw/ink";
import { applyInk, MAX_BATCH_POINTS } from "../../../lib/party/draw/ink";

/** The least time between two messages. */
const GAP_MS = 100;

interface Waiting {
    readonly turn: number;
    change: InkChange;
}

export function useInk(turn: number, shown: readonly InkOp[], send: MatchProps["send"]) {
    const [mine, setMine] = useState<{ turn: number; ops: readonly InkOp[] } | null>(null);
    const latest = useRef(mine);
    const queue = useRef<Waiting[]>([]);
    const busy = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sender = useRef(send);
    sender.current = send;
    useEffect(
        () => () => {
            if (timer.current) clearTimeout(timer.current);
        },
        []
    );

    const pump = () => {
        if (busy.current) return;
        const next = queue.current.shift();
        if (!next) return;
        busy.current = true;
        const answer = sender.current({ type: "ink", turn: next.turn, change: next.change });
        void Promise.resolve(answer).then((taken) => {
            // Refused: what the server holds is what there is
            if (taken === false) {
                queue.current = [];
                latest.current = null;
                setMine(null);
            }
            timer.current = setTimeout(() => {
                busy.current = false;
                pump();
            }, GAP_MS);
        });
    };

    const ink = (change: InkChange) => {
        const held = latest.current?.turn === turn ? latest.current.ops : shown;
        const ops = applyInk(held, change);
        if (!ops) return;
        latest.current = { turn, ops };
        setMine(latest.current);
        const last = queue.current.at(-1);
        const joined = last?.change;
        if (
            change.do === "line" &&
            joined?.do === "line" &&
            last!.turn === turn &&
            joined.id === change.id &&
            (joined.points.length + change.points.length) / 2 <= MAX_BATCH_POINTS
        )
            last!.change = { ...joined, points: [...joined.points, ...change.points] };
        else queue.current.push({ turn, change });
        pump();
    };

    return { ops: mine?.turn === turn ? mine.ops : shown, ink };
}
