"use client";

/** A game's progress under its menu: level, numbers, achievements and who else plays it. */

import { useArcadeT } from "../i18n";
import { clock, Rankings } from "../rankings/rankings";
import { PARTY_GAMES } from "../../games/party/definitions";
import { useProgress } from "./use-progress";
import type { PartyKind } from "../../lib/party/schema";
import { Button, Card, CardBody, Skeleton } from "@polaris/ui";
import type { AchievementIcon } from "../../lib/progress/achievements";
import {
    Bot,
    Crown,
    Flame,
    Gem,
    Ghost,
    Lock,
    Medal,
    Star,
    Target,
    Trophy,
    Zap,
    type LucideIcon
} from "lucide-react";

const ICONS: Record<AchievementIcon, LucideIcon> = {
    trophy: Trophy,
    medal: Medal,
    star: Star,
    flame: Flame,
    bot: Bot,
    zap: Zap,
    crown: Crown,
    target: Target,
    ghost: Ghost,
    gem: Gem
};

export function ProgressPanel({ kind }: { kind: PartyKind }) {
    const t = useArcadeT();
    const { data, failed, reload } = useProgress(kind);
    const stats = data?.game;
    if (!data || !stats) {
        if (!failed) return <Skeleton aria-busy="true" className="h-48 w-full" />;
        return (
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <p role="alert">{t("progress.failed")}</p>
                <Button size="sm" variant="outline" onClick={() => void reload()}>
                    {t("progress.retry")}
                </Button>
            </div>
        );
    }
    const share = Math.round(((stats.xp - stats.from) / (stats.to - stats.from)) * 100);
    const numbers: readonly (readonly [string, string | number])[] = [
        [t("progress.played"), stats.played],
        [t("progress.wins"), stats.wins],
        [t("progress.losses"), stats.losses],
        [t("progress.draws"), stats.draws],
        [t("progress.winRate"), `${stats.winRate}%`],
        [t("progress.streak"), stats.streak],
        [t("progress.bestStreak"), stats.bestStreak],
        ...(stats.bestScore === null
            ? []
            : kind === "reaction"
              ? [[t("progress.bestAverage"), t("party.reaction.ms", { ms: stats.bestScore })] as const]
              : [[t("progress.bestScore"), stats.bestScore] as const]),
        ...(stats.fastestWinMs === null
            ? []
            : [[t("progress.fastestWin"), clock(stats.fastestWinMs)] as const])
    ];
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-4">
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-lg font-semibold">{t("progress.title")}</h2>
                    <p className="text-sm text-muted-foreground">
                        {t("progress.level", { level: stats.level })} -{" "}
                        {t("progress.xp", { xp: stats.xp, to: stats.to })}
                    </p>
                </div>
                <div
                    role="progressbar"
                    aria-label={t("progress.level", { level: stats.level })}
                    aria-valuenow={share}
                    className="h-2 overflow-hidden rounded-full bg-muted"
                >
                    <div className="h-full bg-primary" style={{ width: `${share}%` }} />
                </div>
                <dl className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3">
                    {numbers.map(([label, value]) => (
                        <div key={label} className="min-w-0">
                            <dt className="truncate text-xs text-muted-foreground" title={label}>
                                {label}
                            </dt>
                            <dd className="text-lg font-semibold">{value}</dd>
                        </div>
                    ))}
                </dl>
                <p className="text-xs text-muted-foreground">{t("progress.serverOnly")}</p>
                <h3 className="font-medium">{t("progress.heading")}</h3>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2">
                    {data.achievements.map((each, index) => {
                        const open = !each.secret && each.unlockedAt !== null;
                        const Icon = each.secret ? Lock : ICONS[each.icon];
                        const { title, body } = each.secret
                            ? { title: t("progress.secret"), body: t("progress.secretHint") }
                            : (each.text ?? {
                                  title: t(`progress.achievements.${each.words}.title` as never),
                                  body: t(`progress.achievements.${each.words}.body` as never)
                              });
                        return (
                            <li
                                key={each.secret ? `secret-${index}` : each.id}
                                data-unlocked={open}
                                className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-3 text-center ${open ? "border-primary bg-muted" : "text-muted-foreground"}`}
                            >
                                <Icon
                                    className={`h-9 w-9 shrink-0 ${open ? "text-primary" : ""}`}
                                    aria-hidden
                                />
                                <div className="min-w-0 max-w-full">
                                    <p className="break-words text-sm font-medium">{title}</p>
                                    <p className="break-words text-xs">{body}</p>
                                    {!open && !each.secret && (
                                        <p className="sr-only">{t("progress.locked")}</p>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
                <Rankings
                    game={kind}
                    gameId={PARTY_GAMES.find((each) => each.party === kind)!.id}
                />
            </CardBody>
        </Card>
    );
}
