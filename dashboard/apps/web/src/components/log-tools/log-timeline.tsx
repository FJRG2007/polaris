"use client";

/** How much was logged when, by level. Choosing a bar narrows the log to it. */

import { cn } from "@polaris/ui";
import { useRef, useState } from "react";
import type { LogBar } from "@/lib/log-explore";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface LogRange {
    readonly from: number;
    readonly to: number;
}

export function useRangeText(withDates: boolean): (range: LogRange) => string {
    const format = useDisplayFormat();
    const at = (value: number) =>
        withDates ? format.dateTime(new Date(value), { seconds: true }) : format.time(new Date(value), { seconds: true });
    return (range) => `${at(range.from)} - ${at(range.to)}`;
}

export function LogTimeline({
    bars,
    range,
    onRange,
    withDates
}: {
    bars: readonly LogBar[];
    range: LogRange | null;
    onRange: (range: LogRange | null) => void;
    withDates: boolean;
}) {
    const t = useTranslations("components");
    const text = useRangeText(withDates);
    const strip = useRef<HTMLDivElement>(null);
    // One stop for the keyboard; the arrows move along the bars.
    const [focused, setFocused] = useState(0);
    const tallest = Math.max(1, ...bars.map((bar) => bar.error + bar.warn + bar.info));

    function move(by: number): void {
        const next = Math.min(bars.length - 1, Math.max(0, focused + by));
        setFocused(next);
        (strip.current?.children[next] as HTMLElement | undefined)?.focus();
    }

    return (
        <div
            ref={strip}
            role="group"
            aria-label={t("logViewer.timeline")}
            className="flex h-10 min-w-0 items-stretch gap-px"
            onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                move(event.key === "ArrowLeft" ? -1 : 1);
            }}
        >
            {bars.map((bar, index) => {
                const total = bar.error + bar.warn + bar.info;
                const chosen = range !== null && bar.from < range.to && bar.to > range.from;
                const label = `${text(bar)}: ${t("logViewer.timelineBar", { count: total, errors: bar.error })}`;
                return (
                    <button
                        key={index}
                        type="button"
                        tabIndex={index === focused ? 0 : -1}
                        aria-label={label}
                        aria-pressed={chosen}
                        title={label}
                        onFocus={() => setFocused(index)}
                        onClick={() =>
                            onRange(range?.from === bar.from && range.to === bar.to ? null : { from: bar.from, to: bar.to })
                        }
                        className={cn(
                            "flex min-w-0 flex-1 flex-col justify-end rounded-sm transition-colors hover:bg-muted",
                            range && !chosen && "opacity-40"
                        )}
                    >
                        {(["error", "warn", "info"] as const).map((level) =>
                            bar[level] === 0 ? null : (
                                <span
                                    key={level}
                                    aria-hidden
                                    style={{ height: `${(bar[level] / tallest) * 100}%` }}
                                    className={cn("block min-h-0.5 w-full", {
                                        "bg-danger": level === "error",
                                        "bg-warning": level === "warn",
                                        "bg-sky-400/60": level === "info"
                                    })}
                                />
                            )
                        )}
                    </button>
                );
            })}
        </div>
    );
}
