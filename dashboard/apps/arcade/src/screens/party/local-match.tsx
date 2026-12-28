"use client";

/**
 * A match on one device: taking turns, or against the computer. The screen runs
 * the same rules the server does, and hands the device over between players
 * where one must not see what the other holds.
 */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import * as ai from "../../lib/party/ai";
import { MatchBoard } from "./match-view";
import { useMatchSounds } from "../kit/match-sounds";
import * as engine from "../../lib/party/engine";
import { randomFleet, seaReport } from "../../lib/party/rules/sea";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Action, PartyKind, Quiz } from "../../lib/party/schema";

/** How long the computer seems to think. */
const THINK_MS = 700;

/** What the last shot did, told while the device changes hands. */
function lastShot(match: engine.Match): "hit" | "miss" | "sunk" | null {
    const fleet = match.fleets[match.turn];
    if (match.kind !== "sea" || match.phase !== "playing" || match.last === null || !fleet)
        return null;
    const report = seaReport(fleet, match.shots[match.turn === 0 ? 1 : 0]);
    if (report.sunk.some((cells) => cells.includes(match.last!))) return "sunk";
    return report.shots.find((shot) => shot.cell === match.last)?.hit ? "hit" : "miss";
}

export interface LocalOptions {
    readonly kind: PartyKind;
    readonly names: readonly string[];
    readonly quiz?: Quiz;
    /** Set where the second seat is the computer's. */
    readonly level?: ai.Level;
}

function begin({ kind, names, quiz, level }: LocalOptions): engine.Match {
    let match = engine.createMatch(kind, { quiz, turns: kind === "quiz" });
    for (const [index, name] of names.entries()) {
        const computer = level !== undefined && index === 1;
        match = engine.joinMatch(match, { id: String(index), name, computer }) ?? match;
    }
    if (kind !== "quiz") return match;
    return (
        engine.act(match, { host: true, playerId: null }, { type: "start" }, Date.now()) ?? match
    );
}

/** Whose hands the device is in: the player due to act. */
function seatDue(match: engine.Match, computer: boolean): number {
    if (computer) return 0;
    if (match.kind === "quiz") return match.answering;
    if (match.phase === "placing") return match.fleets[0] ? 1 : 0;
    return match.turn;
}

/** The computer's next action, or null when nothing waits on it. */
function computerAction(match: engine.Match, level: ai.Level): Action | null {
    if (match.phase === "placing")
        return match.fleets[1] ? null : { type: "place", ships: randomFleet() };
    if (match.phase !== "playing" || match.turn !== 1) return null;
    if (match.kind !== "sea") {
        const move = ai.gridMove(match.board, engine.shapeOf(match.kind), 1, level);
        return { type: "move", move };
    }
    // From what its own shots have shown, never from where the ships are
    const seen = engine.viewFor(match, { host: false, playerId: "1" }, 0).sides![0];
    return { type: "shoot", cell: ai.seaShot(seen.shots, seen.sunk, level) };
}

export function LocalMatch(options: LocalOptions) {
    const t = useArcadeT();
    const [match, setMatch] = useState(() => begin(options));
    const computer = options.level !== undefined;
    const due = seatDue(match, computer);
    // Ships are hidden between the two players, so each asks for the device
    const hidden =
        !computer &&
        match.kind === "sea" &&
        (match.phase === "placing" || match.phase === "playing");
    const [holder, setHolder] = useState<number | null>(hidden ? null : due);
    const player = match.players[due];

    const send = useCallback(
        (action: Action) =>
            setMatch((current) => {
                const actor = {
                    host: true,
                    playerId: current.players[seatDue(current, computer)]?.id ?? null
                };
                return engine.act(current, actor, action, Date.now()) ?? current;
            }),
        [computer]
    );

    useEffect(() => {
        if (options.level === undefined) return;
        const action = computerAction(match, options.level);
        if (!action) return;
        const timer = setTimeout(() => {
            setMatch(
                (current) =>
                    engine.act(current, { host: false, playerId: "1" }, action, Date.now()) ??
                    current
            );
        }, THINK_MS);
        return () => clearTimeout(timer);
    }, [match, options.level]);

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
    const viewer =
        match.kind === "quiz" && match.phase !== "question" ? null : actor.playerId;
    const view = useMemo(
        () => engine.viewFor(match, { host: true, playerId: viewer }, Date.now()),
        [match, viewer]
    );
    useMatchSounds(view, !computer);

    const quizTurn = match.kind === "quiz" && match.phase === "question" && match.deadline === null;
    if (player && (quizTurn || (hidden && holder !== due))) {
        const shot = lastShot(match);
        return (
            <div key={due} className="kit-rise m-auto flex flex-col items-center gap-4 py-8 text-center">
                {shot && <p className="text-3xl font-bold capitalize">{t(`party.${shot}`)}</p>}
                <p className="max-w-full break-words text-xl font-semibold" aria-live="polite">
                    {t("party.passTo", { name: player.name })}
                </p>
                <Button
                    size="lg"
                    data-cursor
                    onClick={() => {
                        setHolder(due);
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
