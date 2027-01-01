"use client";

/**
 * Sudoku on screen. A cell is picked, then a digit: on the pad under the board,
 * or typed. Arrows, a gamepad and a TV remote move between cells and the pad
 * like any other controls. The picked cell's row, column, box and digit stand out.
 */

import { useArcadeT } from "../../i18n";
import { cn, Button } from "@polaris/ui";
import { BoardBox } from "../../kit/board-box";
import type { MatchProps } from "../match-view";
import { useState, type KeyboardEvent } from "react";
import { Eraser, Lightbulb, Pencil, Undo2 } from "lucide-react";
import { boxOf, colOf, rowOf } from "../../../lib/party/sudoku/generator";
import type { SudokuView as Table } from "../../../lib/party/sudoku/rules";
import { PuzzleStatus, timeText, useBest, useElapsed } from "../puzzle/chrome";

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function Grid({
    table,
    picked,
    pick
}: {
    table: Table;
    picked: number | null;
    pick: (cell: number) => void;
}) {
    const t = useArcadeT();
    const held = picked === null ? 0 : (table.values[picked] ?? 0);
    return (
        <BoardBox ratio={1}>
            <div
                role="group"
                aria-label={t("party.board")}
                className="grid h-full w-full select-none grid-cols-9 grid-rows-[repeat(9,minmax(0,1fr))] overflow-hidden rounded-lg border-2 border-foreground bg-background"
                style={{ containerType: "inline-size" }}
            >
                {table.values.map((value, cell) => {
                    const given = table.given[cell]!;
                    const wrong = table.wrong.includes(cell);
                    const notes = table.notes[cell] ?? 0;
                    const near =
                        picked !== null &&
                        (rowOf(cell) === rowOf(picked) ||
                            colOf(cell) === colOf(picked) ||
                            boxOf(cell) === boxOf(picked));
                    const same = held > 0 && value === held;
                    const content = value
                        ? String(value)
                        : notes
                          ? t("party.sudoku.notesOf", {
                                digits: DIGITS.filter((each) => notes & (1 << each)).join(", ")
                            })
                          : t("party.sudoku.empty");
                    return (
                        <button
                            key={cell}
                            type="button"
                            data-quiet
                            data-target={cell}
                            data-cursor={cell === 40 ? true : undefined}
                            data-given={given || undefined}
                            data-wrong={wrong || undefined}
                            data-same={same || undefined}
                            aria-pressed={cell === picked}
                            aria-label={t("party.cell", {
                                row: rowOf(cell) + 1,
                                column: colOf(cell) + 1,
                                content: wrong
                                    ? t("party.sudoku.wrongDigit", { digit: value })
                                    : content
                            })}
                            onClick={() => pick(cell)}
                            className={cn(
                                "relative flex min-h-0 min-w-0 items-center justify-center border-border p-0 outline-none focus-visible:z-10 focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-ring",
                                colOf(cell) % 3 === 2 && colOf(cell) < 8
                                    ? "border-r-2 border-r-foreground"
                                    : colOf(cell) < 8 && "border-r",
                                rowOf(cell) % 3 === 2 && rowOf(cell) < 8
                                    ? "border-b-2 border-b-foreground"
                                    : rowOf(cell) < 8 && "border-b",
                                near && "bg-muted",
                                same && "bg-primary/25",
                                cell === picked && "bg-primary/40",
                                wrong && "bg-danger/20"
                            )}
                        >
                            {value ? (
                                <span
                                    key={value}
                                    aria-hidden
                                    className={cn(
                                        "leading-none",
                                        given ? "font-black" : "kit-pop font-medium text-primary",
                                        wrong && "kit-shake text-danger"
                                    )}
                                    style={{ fontSize: "6.5cqw" }}
                                >
                                    {value}
                                </span>
                            ) : notes ? (
                                <span
                                    aria-hidden
                                    className="grid h-full w-full grid-cols-3 grid-rows-3 text-muted-foreground"
                                    style={{ fontSize: "2.4cqw" }}
                                >
                                    {DIGITS.map((each) => (
                                        <span
                                            key={each}
                                            className={cn(
                                                "flex items-center justify-center leading-none",
                                                held === each && "font-bold text-primary"
                                            )}
                                        >
                                            {notes & (1 << each) ? each : ""}
                                        </span>
                                    ))}
                                </span>
                            ) : null}
                        </button>
                    );
                })}
            </div>
        </BoardBox>
    );
}

export function SudokuView(props: MatchProps) {
    const { view, send, coach } = props;
    const table = view.sudoku!;
    const t = useArcadeT();
    const [picked, setPicked] = useState<number | null>(null);
    const [noting, setNoting] = useState(false);
    const [help, setHelp] = useState(false);
    const elapsed = useElapsed(table.elapsedMs, table.running);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const over = view.phase === "over";
    const { mode, winners, empty } = table;
    const solo = mode === "solo";
    const playing = !over && seat >= 0;
    const mistakes = table.mistakes.reduce((sum, each) => sum + each, 0);
    const hints = table.hints.reduce((sum, each) => sum + each, 0);
    // A best is for a board solved alone with no hint taken
    const best = useBest(
        `sudoku.${table.difficulty}${table.check ? "" : ".unchecked"}`,
        solo && over && !hints && !coach ? table.elapsedMs : null
    );
    const left = (digit: number) =>
        9 -
        table.values.filter((value, cell) => value === digit && !table.wrong.includes(cell)).length;

    /** Sends only what the rules would take, so no refusal is ever shown. */
    const write = (digit: number, cell: number | null = picked) => {
        if (!playing || cell === null || table.given[cell]) return;
        const value = table.values[cell] ?? 0;
        if (noting && digit) {
            if (!value) send({ type: "fill", cell, digit, note: true });
            return;
        }
        const proven = table.check && value > 0 && !table.wrong.includes(cell);
        if (proven || (value === digit && !(digit === 0 && table.notes[cell]))) return;
        send({ type: "fill", cell, digit });
    };
    const keys = (event: KeyboardEvent<HTMLElement>) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        // Typed on a cell reached with the arrows, the digit goes in that cell
        const target = (event.target as HTMLElement).dataset.target;
        const cell = target === undefined ? picked : Number(target);
        const digit = /^[1-9]$/.test(event.key)
            ? Number(event.key)
            : ["0", "Backspace", "Delete"].includes(event.key)
              ? 0
              : null;
        if (digit !== null) {
            setPicked(cell);
            write(digit, cell);
        } else if (event.key.toLowerCase() === "n") setNoting((on) => !on);
        else return;
        event.preventDefault();
    };

    const full = !over && table.values.length > 0 && table.values.every(Boolean);
    const line = full
        ? t("party.sudoku.full")
        : solo
          ? t(over ? "party.puzzle.cleared" : "party.sudoku.find")
          : mode === "coop"
            ? t(over ? "party.sudoku.teamWon" : "party.sudoku.together")
            : undefined;

    return (
        <div
            className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-2"
            onKeyDown={keys}
        >
            <PuzzleStatus {...props} turn={-1} winners={winners} line={line} />
            <p className="flex max-w-full flex-wrap justify-center gap-x-4 text-sm text-muted-foreground">
                <span>{t(`party.house.values.sudoku.difficulty.${table.difficulty}`)}</span>
                {table.daily && <span>{t("party.house.options.sudoku.daily")}</span>}
                <span className="tabular-nums" role="timer">
                    {t("party.puzzle.time", { time: timeText(elapsed) })}
                </span>
                {table.check && <span>{t("party.sudoku.mistakes", { count: mistakes })}</span>}
                {hints > 0 && <span>{t("party.sudoku.hints", { count: hints })}</span>}
                {solo && best !== null && (
                    <span>{t("party.puzzle.best", { time: timeText(best) })}</span>
                )}
            </p>
            {mode === "race" && (
                <ul className="flex max-w-full flex-wrap justify-center gap-2 text-sm">
                    {view.players.map((player, index) => (
                        <li key={player.id} className="min-w-0 rounded-full bg-muted px-3 py-1">
                            <span className="break-words">
                                {t("party.mines.progress", {
                                    name: player.name,
                                    percent: Math.floor(
                                        ((table.progress[index] ?? 0) / Math.max(1, empty)) * 100
                                    )
                                })}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {table.values.length ? (
                <Grid table={table} picked={picked} pick={setPicked} />
            ) : (
                <p className="max-w-full break-words text-center text-muted-foreground">
                    {t("party.puzzle.watching")}
                </p>
            )}
            {playing && (
                <div data-dock className="flex w-full min-w-0 max-w-xl shrink-0 flex-col gap-2">
                    <div
                        role="group"
                        aria-label={t("party.sudoku.pad")}
                        className="grid grid-cols-9 gap-1"
                    >
                        {DIGITS.map((digit) => (
                            <Button
                                key={digit}
                                variant="outline"
                                data-digit={digit}
                                aria-label={t("party.sudoku.digit", {
                                    digit,
                                    count: Math.max(0, left(digit))
                                })}
                                className={cn(
                                    "h-12 min-w-0 px-0 text-xl font-bold",
                                    left(digit) <= 0 && "opacity-40"
                                )}
                                onClick={() => write(digit)}
                            >
                                {digit}
                            </Button>
                        ))}
                    </div>
                    <div className="flex max-w-full flex-wrap justify-center gap-2">
                        <Button
                            size="sm"
                            variant={noting ? "primary" : "outline"}
                            aria-pressed={noting}
                            data-action="notes"
                            onClick={() => setNoting((on) => !on)}
                        >
                            <Pencil className="h-4 w-4" aria-hidden />
                            {t("party.sudoku.notes")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            data-action="erase"
                            onClick={() => write(0)}
                        >
                            <Eraser className="h-4 w-4" aria-hidden />
                            {t("party.sudoku.erase")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            data-action="undo"
                            aria-disabled={!table.canUndo}
                            className={cn(!table.canUndo && "opacity-50")}
                            onClick={() => table.canUndo && send({ type: "undo" })}
                        >
                            <Undo2 className="h-4 w-4" aria-hidden />
                            {t("party.sudoku.undo")}
                        </Button>
                        {mode !== "race" && (
                            <Button
                                size="sm"
                                variant="outline"
                                data-action="hint"
                                onClick={() =>
                                    send({
                                        type: "hint",
                                        ...(picked === null ? {} : { cell: picked })
                                    })
                                }
                            >
                                <Lightbulb className="h-4 w-4" aria-hidden />
                                {t("party.sudoku.hint")}
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-expanded={help}
                            onClick={() => setHelp((open) => !open)}
                        >
                            {t("party.howTo")}
                        </Button>
                    </div>
                </div>
            )}
            {help && (
                <p className="max-w-xl text-center text-sm text-muted-foreground">
                    {t("party.rules.sudoku")}
                </p>
            )}
        </div>
    );
}
