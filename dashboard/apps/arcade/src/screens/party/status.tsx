"use client";

/** Whose turn it is, or how a board game ended, with the running score. */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import type { MatchProps } from "./match-view";

export function BoardStatus({ view, send, shared }: MatchProps) {
    const t = useArcadeT();
    const { winner, you } = view;
    const mine = shared ? null : you.seat;
    const name = (seat: number) => view.players[seat]?.name ?? "";
    const line =
        view.phase === "over"
            ? winner === "draw"
                ? t("party.draw")
                : winner === null
                  ? ""
                  : winner === mine
                    ? t("party.youWin")
                    : t("party.wins", { name: name(winner) })
            : mine === view.turn
              ? t("party.yourTurn")
              : t("party.turnOf", { name: name(view.turn) });
    return (
        <div className="flex min-w-0 flex-col items-center gap-2 text-center">
            <p className="max-w-full break-words text-xl font-semibold" aria-live="polite">
                {line}
            </p>
            <p className="text-sm text-muted-foreground">
                {view.players
                    .map((player) => t("party.score", { name: player.name, count: player.score }))
                    .join(" - ")}
            </p>
            {view.phase === "over" && (you.host || you.seat !== null) && (
                <Button onClick={() => send({ type: "rematch" })}>{t("party.again")}</Button>
            )}
        </div>
    );
}
