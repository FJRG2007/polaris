"use client";

/**
 * The board of five keys: the rows, and the keys under them. A keyboard types
 * straight into the row; the on-screen keys serve a finger, a TV remote and a
 * gamepad, which move between them like any other controls. It serves a match
 * and the word of the day alike.
 */

import { cn } from "@polaris/ui";
import { Delete } from "lucide-react";
import { useArcadeT } from "../../i18n";
import * as rules from "../../../lib/party/word/rules";
import { useEffect, useRef, useState, type ReactNode } from "react";

const TILE: Record<rules.Score, string> = {
    2: "border-success bg-success text-white",
    1: "border-warning border-4 bg-warning/20 text-foreground",
    0: "border-border bg-muted text-muted-foreground"
};
const STATE = ["absent", "near", "right"] as const;

/** The best any guess has shown of each letter. */
function known(board: rules.WordBoard): ReadonlyMap<string, rules.Score> {
    const found = new Map<string, rules.Score>();
    for (const [row, guess] of (board.guesses ?? []).entries())
        for (const [at, letter] of [...guess].entries()) {
            const mark = board.scores[row]![at]!;
            if (mark >= (found.get(letter) ?? 0)) found.set(letter, mark);
        }
    return found;
}

export function Grid({
    board,
    typed,
    small
}: {
    board: rules.WordBoard;
    typed: string;
    small?: boolean;
}) {
    const t = useArcadeT();
    return (
        <div
            role="group"
            aria-label={t("party.board")}
            className={cn(
                "grid w-full gap-1",
                small ? "max-w-[6rem]" : "max-w-[min(22rem,45cqh)]"
            )}
        >
            {Array.from({ length: rules.TRIES }, (_, row) => {
                const marks = board.scores[row];
                const letters = marks
                    ? (board.guesses?.[row] ?? "")
                    : row === board.scores.length
                      ? typed
                      : "";
                return (
                    <div
                        key={row}
                        className="grid grid-cols-5 gap-1"
                        data-row={row}
                        {...(small
                            ? {}
                            : {
                                  role: "img",
                                  "aria-label": t("party.word.row", {
                                      row: row + 1,
                                      content: Array.from({ length: rules.LENGTH }, (_, at) =>
                                          letters[at]
                                              ? marks
                                                  ? t("party.word.tile", {
                                                        letter: letters[at]!,
                                                        state: t(`party.word.${STATE[marks[at]!]!}`)
                                                    })
                                                  : letters[at]!
                                              : t("party.word.blank")
                                      ).join(", ")
                                  })
                              })}
                    >
                        {Array.from({ length: rules.LENGTH }, (_, at) => (
                            <span
                                key={at}
                                data-mark={marks ? marks[at] : undefined}
                                className={cn(
                                    "flex aspect-square items-center justify-center rounded-md border-2 font-bold uppercase",
                                    small ? "text-[0.6rem]" : "text-2xl sm:text-3xl",
                                    marks ? cn("kit-pop", TILE[marks[at]!]) : "border-border"
                                )}
                                style={marks ? { animationDelay: `${at * 90}ms` } : undefined}
                            >
                                {small ? "" : letters[at]}
                            </span>
                        ))}
                    </div>
                );
            })}
        </div>
    );
}

export interface PlayProps {
    readonly lang: rules.Lang;
    readonly board: rules.WordBoard;
    readonly hard?: boolean;
    readonly listed?: boolean;
    readonly playing: boolean;
    /** Another board, or another's turn: the row being typed starts empty. */
    readonly round?: string;
    readonly onGuess: (word: string) => void;
    /** Whether the keys are drawn: not for a watcher, nor once it is over. */
    readonly keys: boolean;
    /** Drawn beside the grid, as the other racers' boards. */
    readonly beside?: ReactNode;
    /** Drawn between the grid and the keys. */
    readonly children?: ReactNode;
}

export function WordPlay({
    lang,
    board,
    hard = false,
    listed = false,
    playing,
    round = "",
    onGuess,
    keys: drawKeys,
    beside,
    children
}: PlayProps) {
    const t = useArcadeT();
    const [typed, setTyped] = useState("");
    const [refused, setRefused] = useState<rules.Refusal | null>(null);
    const held = useRef("");
    held.current = typed;

    // A row taken, or another board in hand, starts an empty one
    useEffect(() => {
        setTyped("");
        setRefused(null);
    }, [board.scores.length, round]);

    const letters = rules.KEYBOARDS[lang].join("");
    const type = (letter: string) => {
        if (!playing) return;
        setRefused(null);
        setTyped((word) => (word.length < rules.LENGTH ? word + letter : word));
    };
    const erase = () => {
        setRefused(null);
        setTyped((word) => word.slice(0, -1));
    };
    const enter = () => {
        if (!playing) return;
        const word = held.current;
        const why = rules.refusal(lang, board.guesses ?? [], board.scores, word, { hard, listed });
        if (why) return setRefused(why);
        onGuess(word);
    };
    const pressed = useRef({ type, erase, enter });
    pressed.current = { type, erase, enter };

    useEffect(() => {
        if (!playing) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, [role="dialog"]')) return;
            const key = event.key.toLowerCase();
            // Ahead of the screen's own keys, which read W, A, S and D as ways
            if (key.length === 1 && letters.includes(key)) pressed.current.type(key);
            else if (key === "backspace") pressed.current.erase();
            // On a control, Enter presses that control
            else if (key === "enter" && !target?.closest("button, a")) pressed.current.enter();
            else return;
            event.preventDefault();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [playing, letters]);

    const marks = known(board);
    // Keys keep no focus from a pointer, so Enter after one still sends the row
    const still = (event: React.MouseEvent) => event.preventDefault();

    return (
        <>
            <div className="flex w-full min-w-0 flex-1 flex-wrap items-center justify-center gap-4">
                <Grid board={board} typed={typed} />
                {beside}
            </div>
            <p role="alert" className="text-sm text-danger empty:hidden">
                {refused && t(`party.word.${refused}`)}
            </p>
            {children}
            {drawKeys && (
                <div className="flex w-full max-w-xl shrink-0 flex-col gap-1">
                    {rules.KEYBOARDS[lang].map((row, at) => (
                        <div key={row} className="flex min-w-0 justify-center gap-1">
                            {at === 2 && (
                                <button
                                    type="button"
                                    data-key="enter"
                                    aria-disabled={!playing}
                                    className="h-12 min-w-0 flex-[2] rounded-md border border-border bg-primary px-1 text-xs font-semibold text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                                    onMouseDown={still}
                                    onClick={enter}
                                >
                                    <span className="block truncate">{t("party.word.enter")}</span>
                                </button>
                            )}
                            {[...row].map((letter) => {
                                const mark = marks.get(letter);
                                return (
                                    <button
                                        key={letter}
                                        type="button"
                                        data-key={letter}
                                        data-cursor={letter === "q" ? true : undefined}
                                        data-mark={mark}
                                        aria-label={
                                            mark === undefined
                                                ? letter
                                                : t("party.word.tile", {
                                                      letter,
                                                      state: t(`party.word.${STATE[mark]!}`)
                                                  })
                                        }
                                        aria-disabled={!playing}
                                        className={cn(
                                            "h-12 min-w-0 flex-1 rounded-md border-2 text-base font-bold uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                                            mark === undefined ? "border-border bg-card" : TILE[mark],
                                            mark === 0 && "opacity-50"
                                        )}
                                        onMouseDown={still}
                                        onClick={() => type(letter)}
                                    >
                                        {letter}
                                    </button>
                                );
                            })}
                            {at === 2 && (
                                <button
                                    type="button"
                                    data-key="erase"
                                    aria-label={t("party.word.erase")}
                                    aria-disabled={!playing}
                                    className="flex h-12 min-w-0 flex-[2] items-center justify-center rounded-md border border-border bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                                    onMouseDown={still}
                                    onClick={erase}
                                >
                                    <Delete className="h-5 w-5" aria-hidden />
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </>
    );
}
