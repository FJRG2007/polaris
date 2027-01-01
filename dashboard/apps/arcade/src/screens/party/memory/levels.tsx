"use client";

/** The map of levels, and what a level's match offers once it has ended. */

import { useArcadeT } from "../../i18n";
import { useLevels } from "./use-levels";
import { createContext, useState } from "react";
import { Button, cn, Skeleton } from "@polaris/ui";
import { ArrowLeft, Lock, Star } from "lucide-react";
import { LEVEL_COUNT, levelOpen, levelRules } from "../../../lib/party/memory/levels";

/** Where a level match can lead, given by the page that opened it. */
export const LevelNav = createContext<{
    readonly play: (level: number) => void;
    readonly map: () => void;
} | null>(null);

export function Stars({ count, className }: { count: number; className?: string }) {
    const t = useArcadeT();
    return (
        <span
            role="img"
            aria-label={t("party.memory.levels.stars", { count })}
            className="flex justify-center gap-0.5"
        >
            {[1, 2, 3].map((each) => (
                <Star
                    key={each}
                    aria-hidden
                    className={cn(
                        "h-3 w-3",
                        each <= count ? "fill-current text-primary" : "text-muted-foreground",
                        className
                    )}
                />
            ))}
        </span>
    );
}

export function LevelMap({
    busy,
    onPlay,
    onBack
}: {
    busy: boolean;
    onPlay: (level: number) => void;
    onBack: () => void;
}) {
    const t = useArcadeT();
    const { stars, failed, reload } = useLevels();
    /** The locked level last pressed, to say what opens it. */
    const [locked, setLocked] = useState<number | null>(null);
    const numbers = Array.from({ length: LEVEL_COUNT }, (_, index) => index + 1);
    const next = stars && numbers.filter((level) => levelOpen(stars, level)).at(-1);
    const goals = (level: number) => {
        const rules = levelRules(level)!;
        return [
            t("party.memory.levels.pairs", { count: (rules.cols * rules.rows) / 2 }),
            rules.moveLimit && t("party.memory.levels.moveLimit", { count: rules.moveLimit }),
            rules.timeLimitMs &&
                t("party.memory.levels.timeLimit", { seconds: rules.timeLimitMs / 1000 }),
            rules.shuffleEvery && t("party.memory.levels.shuffles")
        ]
            .filter(Boolean)
            .join(", ");
    };
    return (
        <section className="flex min-w-0 flex-col items-center gap-3">
            <div className="flex w-full min-w-0 flex-wrap items-center gap-3">
                <Button variant="ghost" data-back onClick={onBack}>
                    <ArrowLeft className="h-4 w-4" aria-hidden />
                    {t("party.back")}
                </Button>
                <h2 className="min-w-0 text-lg font-semibold">{t("party.memory.levels.title")}</h2>
            </div>
            <p role="status" className="text-center text-sm text-muted-foreground">
                {locked === null
                    ? t("party.memory.levels.hint")
                    : t("party.memory.levels.locked", { previous: locked - 1 })}
            </p>
            {!stars && failed ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <p role="alert">{t("progress.failed")}</p>
                    <Button size="sm" variant="outline" onClick={() => void reload()}>
                        {t("progress.retry")}
                    </Button>
                </div>
            ) : !stars ? (
                <Skeleton aria-busy="true" className="h-72 w-full max-w-md" />
            ) : (
                <ol className="grid w-full max-w-md grid-cols-[repeat(auto-fill,minmax(4rem,1fr))] gap-2">
                    {numbers.map((level) => {
                        const open = levelOpen(stars, level);
                        const label = t("party.memory.levels.level", { level });
                        const about = open
                            ? goals(level)
                            : t("party.memory.levels.locked", { previous: level - 1 });
                        return (
                            <li key={level} className="min-w-0">
                                <Button
                                    variant={level === next ? "primary" : "outline"}
                                    className="h-16 w-full flex-col gap-1 px-1"
                                    data-cursor={level === next ? true : undefined}
                                    aria-disabled={!open || busy}
                                    aria-label={`${label}: ${about}`}
                                    title={about}
                                    onClick={() => {
                                        if (!open) return setLocked(level);
                                        if (!busy) onPlay(level);
                                    }}
                                >
                                    <span className="text-lg font-bold tabular-nums">{level}</span>
                                    {open ? (
                                        <Stars
                                            count={stars[level] ?? 0}
                                            className={
                                                level === next ? "text-primary-foreground" : ""
                                            }
                                        />
                                    ) : (
                                        <Lock className="h-3 w-3" aria-hidden />
                                    )}
                                </Button>
                            </li>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}
