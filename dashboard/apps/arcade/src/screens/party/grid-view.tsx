"use client";

/** Three and four in a row. Seats differ by shape as well as color. */

import { cn } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { BoardStatus } from "./status";
import { Circle, X } from "lucide-react";
import type { MatchProps } from "./match-view";
import { shapeOf } from "../../lib/party/engine";
import { landing, type Cell } from "../../lib/party/rules/grid";

function Piece({ seat, cross }: { seat: Cell; cross: boolean }) {
    if (seat === null) return null;
    if (cross) {
        const Icon = seat === 0 ? X : Circle;
        const tone = seat === 0 ? "text-primary" : "text-warning";
        return <Icon className={cn("h-3/4 w-3/4", tone)} strokeWidth={3} aria-hidden />;
    }
    return (
        <span
            aria-hidden
            className={cn(
                "block",
                seat === 0
                    ? "h-4/5 w-4/5 rounded-full bg-primary"
                    : "h-3/5 w-3/5 rotate-45 rounded-sm bg-warning"
            )}
        />
    );
}

export function GridView({ view, send, shared }: MatchProps) {
    const t = useArcadeT();
    const shape = shapeOf(view.kind);
    const mine = view.phase === "playing" && view.you.seat === view.turn;
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-4">
            <BoardStatus view={view} send={send} shared={shared} />
            <div
                role="group"
                aria-label={t("party.board")}
                className="grid w-full gap-1.5"
                style={{
                    gridTemplateColumns: `repeat(${shape.width}, minmax(0, 1fr))`,
                    maxWidth: `min(100%, ${shape.width * 6}rem, 70vh)`
                }}
            >
                {view.board.map((owner, cell) => {
                    const column = cell % shape.width;
                    const move = shape.gravity ? column : cell;
                    const open = mine && landing(view.board, shape, move) !== null;
                    const content = owner === null ? t("party.empty") : view.players[owner]?.name;
                    const label = t("party.cell", {
                        row: Math.floor(cell / shape.width) + 1,
                        column: column + 1,
                        content: content ?? ""
                    });
                    return (
                        <button
                            key={cell}
                            type="button"
                            // Never `disabled`: a gamepad's focus would be lost with it
                            aria-disabled={!open}
                            aria-label={
                                shape.gravity
                                    ? `${label}. ${t("party.column", { column: column + 1 })}`
                                    : label
                            }
                            onClick={() => open && send({ type: "move", move })}
                            className={cn(
                                "flex aspect-square min-w-0 items-center justify-center border-2 border-border bg-muted focus-visible:border-primary focus-visible:outline-none",
                                shape.gravity ? "rounded-full" : "rounded-lg",
                                open && "cursor-pointer hover:border-primary",
                                view.last === cell && "border-foreground",
                                view.line.includes(cell) && "border-4 border-primary"
                            )}
                        >
                            <Piece seat={owner} cross={!shape.gravity} />
                        </button>
                    );
                })}
            </div>
        </div>
    );
}
