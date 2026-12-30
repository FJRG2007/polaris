"use client";

/** Who of the people the reader knows is furthest in a game, and whether to be listed. */

import { call } from "../party/api";
import { useArcadeT } from "../i18n";
import { useEffect, useState } from "react";
import { Button, Skeleton, Switch } from "@polaris/ui";
import type { PartyKind } from "../../lib/party/schema";
import type { Board } from "../../lib/progress/leaderboard";

export function Leaderboard({ kind, shared }: { kind: PartyKind; shared: boolean }) {
    const t = useArcadeT();
    const [board, setBoard] = useState<Board | null>(null);
    const [listed, setListed] = useState(shared);
    useEffect(() => setListed(shared), [shared]);
    // The page that could not be read: "" for the first one
    const [failed, setFailed] = useState<string | null>(null);

    const load = async (cursor?: string) => {
        const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
        setFailed(null);
        const answer = await call<Board>(`progress/leaderboard?game=${kind}${query}`);
        if (!answer.ok || !answer.data.rows) return setFailed(cursor ?? "");
        setBoard((seen) => ({
            rows: cursor && seen ? [...seen.rows, ...answer.data.rows] : answer.data.rows,
            next: answer.data.next
        }));
    };
    useEffect(() => void load(), [kind]);

    const share = async (next: boolean) => {
        setListed(next);
        const answer = await call("progress", "PUT", { shared: next });
        if (!answer.ok) setListed(!next);
    };

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{t("progress.leaderboard")}</h3>
                <label className="flex items-center gap-2 text-sm">
                    <Switch
                        checked={listed}
                        onChange={(next) => void share(next)}
                        aria-label={t("progress.share")}
                    />
                    {t("progress.share")}
                </label>
            </div>
            {!board && failed === null && <Skeleton aria-busy="true" className="h-16 w-full" />}
            {failed !== null && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <p role="alert">{t("progress.leaderboardFailed")}</p>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void load(failed || undefined)}
                    >
                        {t("progress.retry")}
                    </Button>
                </div>
            )}
            {board && !board.rows.some((row) => !row.you) && (
                <p className="text-sm text-muted-foreground">{t("progress.leaderboardEmpty")}</p>
            )}
            <ol className="flex min-w-0 flex-col gap-1">
                {board?.rows.map((row, index) => (
                    <li key={row.userId} className="flex min-w-0 items-center gap-3 text-sm">
                        <span className="w-6 shrink-0 text-end text-muted-foreground">
                            {index + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate" title={row.name}>
                            {row.you ? `${row.name} (${t("progress.you")})` : row.name}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                            {t("progress.level", { level: row.level })}
                        </span>
                        <span className="shrink-0">
                            {t("progress.rowWins", { wins: row.wins })}
                        </span>
                    </li>
                ))}
            </ol>
            {board?.next && failed === null && (
                <Button
                    size="sm"
                    variant="outline"
                    className="self-start"
                    onClick={() => void load(board.next!)}
                >
                    {t("progress.more")}
                </Button>
            )}
        </div>
    );
}
