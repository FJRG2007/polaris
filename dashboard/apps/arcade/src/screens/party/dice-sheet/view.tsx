"use client";

/**
 * Five dice on screen: the dice to throw and keep, and everybody's score sheet,
 * where a press on a box of your own writes the dice into it. Every control is
 * a button, so a keyboard, a gamepad and a TV remote walk them.
 */

import { Die } from "../../kit/dice";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { cn, Button } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import type { MatchProps } from "../match-view";
import { SEAT_COLORS } from "../../kit/palette";
import * as rules from "../../../lib/party/dice-sheet/rules";

export function DiceSheetView(props: MatchProps) {
    const { view, send, shared } = props;
    const table = view.sheet!;
    const t = useArcadeT();
    const [hold, setHold] = useState(0);
    // Each die's last throw: a kept one keeps its key, so it holds still
    const thrown = useRef<number[]>([0, 0, 0, 0, 0]);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const over = view.phase === "over";
    const mayPlay = !over && (shared ? true : seat === table.turn);
    // A new turn starts with nothing kept
    useEffect(() => {
        if (!table.throws) setHold(0);
    }, [table.throws, table.turn]);

    for (let die = 0; die < rules.DICE; die++)
        if (!(table.held & (1 << die))) thrown.current[die] = table.ply;
    const boxes = rules.categories(view.rules);
    const offered = mayPlay && table.throws ? rules.preview(table, table.turn, view.rules) : [];
    const colors = view.players.map((_, each) => SEAT_COLORS.sheet[view.colors[each] ?? each]);
    const left = rules.THROWS - table.throws;
    const bonus = view.rules.scoring !== "generala" && view.rules.upperBonus !== false;

    const roll = () => {
        if (mayPlay && left > 0) send({ type: "sheet", do: "roll", hold: table.throws ? hold : 0 });
    };
    const name = (category: rules.Category) => t(`party.sheet.boxes.${category}`);

    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <BoardStatus
                {...props}
                seats={{
                    turn: table.turn,
                    winner:
                        table.winners === null
                            ? null
                            : table.winners.length === 1
                              ? table.winners[0]!
                              : "draw",
                    mine: shared || seat < 0 ? null : seat,
                    seated: seat >= 0,
                    colors: SEAT_COLORS.sheet,
                    note: (each) =>
                        t("party.sheet.total", {
                            count: rules.totalOf(table.sheets[each]!, view.rules)
                        })
                }}
            />
            {table.last && (
                <p className="max-w-full break-words text-center text-sm text-muted-foreground">
                    {t("party.sheet.scored", {
                        name: view.players[table.last.seat]?.name ?? "",
                        box: name(table.last.category),
                        count: table.last.points
                    })}
                </p>
            )}
            {!over && (
                <div className="flex max-w-full flex-col items-center gap-2">
                    <div
                        role="group"
                        aria-label={t("party.sheet.dice")}
                        className="flex max-w-full flex-wrap justify-center gap-2"
                    >
                        {Array.from({ length: rules.DICE }, (_, die) => {
                            const value = table.dice[die] ?? null;
                            const kept = Boolean(hold & (1 << die));
                            const usable = mayPlay && table.throws > 0 && left > 0;
                            return (
                                <button
                                    key={die}
                                    type="button"
                                    data-quiet
                                    data-target={`die-${die}`}
                                    aria-pressed={kept}
                                    aria-disabled={!usable}
                                    aria-label={t("party.sheet.keep", {
                                        value: value ?? t("party.sheet.unthrown")
                                    })}
                                    className={cn(
                                        "rounded-2xl border-2 p-1 transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary motion-reduce:transition-none",
                                        kept
                                            ? "-translate-y-2 border-primary bg-primary/20"
                                            : "border-transparent"
                                    )}
                                    onClick={() => usable && setHold((held) => held ^ (1 << die))}
                                >
                                    <Die
                                        value={value}
                                        rollKey={thrown.current[die]!}
                                        label={String(value ?? "?")}
                                    />
                                </button>
                            );
                        })}
                    </div>
                    <Button
                        size="lg"
                        data-action="roll"
                        data-cursor={mayPlay && left > 0 ? true : undefined}
                        disabled={!mayPlay || left === 0 || hold === (1 << rules.DICE) - 1}
                        onClick={roll}
                    >
                        {t("party.sheet.roll", { count: left })}
                    </Button>
                </div>
            )}
            <div className="min-h-0 w-full max-w-3xl flex-1 overflow-auto">
                <table className="w-full border-separate border-spacing-y-1 text-sm">
                    <thead>
                        <tr>
                            <th className="text-left font-medium text-muted-foreground">
                                {t("party.sheet.box")}
                            </th>
                            {view.players.map((player, each) => (
                                <th
                                    key={player.id}
                                    scope="col"
                                    title={player.name}
                                    className="max-w-24 truncate px-1 text-center"
                                    style={{ color: colors[each] }}
                                >
                                    {player.name}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {boxes.map((category, index) => (
                            <tr key={category} className="bg-muted/60">
                                <th
                                    scope="row"
                                    className="rounded-l-md px-2 py-1 text-left font-medium"
                                >
                                    {name(category)}
                                </th>
                                {view.players.map((player, each) => {
                                    const held = table.sheets[each]![index];
                                    const open = each === table.turn ? offered[index] : null;
                                    return (
                                        <td key={player.id} className="px-1 text-center">
                                            {open !== null && open !== undefined ? (
                                                <Button
                                                    size="sm"
                                                    variant={open > 0 ? "primary" : "outline"}
                                                    data-target={`box-${index}`}
                                                    aria-label={t("party.sheet.write", {
                                                        box: name(category),
                                                        count: open
                                                    })}
                                                    className="min-w-12 tabular-nums"
                                                    onClick={() =>
                                                        send({
                                                            type: "sheet",
                                                            do: "score",
                                                            category: index
                                                        })
                                                    }
                                                >
                                                    {open}
                                                </Button>
                                            ) : (
                                                <span className="tabular-nums">{held ?? "-"}</span>
                                            )}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                        {bonus && (
                            <tr>
                                <th scope="row" className="px-2 text-left font-medium">
                                    {t("party.sheet.bonus", { count: rules.UPPER_TARGET })}
                                </th>
                                {view.players.map((player, each) => (
                                    <td key={player.id} className="text-center tabular-nums">
                                        {rules.bonusOf(table.sheets[each]!, view.rules) ||
                                            `${rules.upperSum(table.sheets[each]!)}/${rules.UPPER_TARGET}`}
                                    </td>
                                ))}
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
