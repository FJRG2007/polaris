"use client";

import { Button } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { Confetti } from "../kit/celebrate";
import { avatarColor } from "../kit/palette";
import type { MatchProps } from "./match-view";
import { GameOverBanner } from "../kit/game-over-banner";

/** The language the built-in sentences and questions are read in: the messages
 *  name their own. */
export function useLanguage(): "en" | "es" {
    return useArcadeT()("party.language") === "es" ? "es" : "en";
}

/** The shared end of a game, with the ones tied at the top. */
export function Ending({
    view,
    send,
    winnerIds,
    line
}: Pick<MatchProps, "view" | "send"> & { winnerIds: readonly string[]; line: string }) {
    const t = useArcadeT();
    const winners = view.players.filter((player) => winnerIds.includes(player.id));
    const [first] = winners;
    const you = view.you.playerId;
    const won = you !== null && winnerIds.includes(you);
    const shared = winners.length > 1;
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {(won || you === null) && <Confetti />}
            <GameOverBanner
                outcome={shared ? "draw" : you === null ? "winner" : won ? "won" : "lost"}
                title={
                    shared
                        ? t("party.draw")
                        : won
                          ? t("party.youWin")
                          : t("party.wins", { name: first?.name ?? "" })
                }
                line={line}
                winner={shared ? undefined : first?.name}
                color={first ? avatarColor(first.name) : undefined}
            >
                {(you !== null || view.you.host) && (
                    <Button size="lg" onClick={() => void send({ type: "rematch" })}>
                        {t("party.again")}
                    </Button>
                )}
            </GameOverBanner>
        </div>
    );
}
