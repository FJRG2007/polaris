"use client";

/**
 * The New Year countdown in the header for as long as the season is on, on the
 * reader's clock, and the greeting after midnight. Pressing it opens the big
 * artwork, a sky to set fireworks off in, and the switch that puts it away for
 * this year. It draws nothing on the server, which does not know the reader's
 * day.
 */

import * as core from "@polaris/core";
import { PartyPopper } from "lucide-react";
import { NewYearArt } from "./new-year-art";
import { Firework, useFireworks } from "./new-year-overlay";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Popover, PopoverContent, PopoverTrigger, Switch } from "@polaris/ui";
import { hideCountdownAction } from "@/app/(app)/account/preferences/seasonal-actions";

/** The year a season's countdown is for: the one coming until December ends,
 *  and the one that arrived from January on. */
export function countdownYear(now: Date): number {
    return now.getMonth() < 6 ? now.getFullYear() : now.getFullYear() + 1;
}

/** The reader's clock, looked at each second in the last hour and each minute
 *  before it. */
function useClock(): Date | null {
    const [now, setNow] = useState<Date | null>(null);
    useLayoutEffect(() => {
        let timer = 0;
        const look = () => {
            window.clearTimeout(timer);
            const at = new Date();
            setNow(at);
            const left = new Date(countdownYear(at), 0, 1).getTime() - at.getTime();
            const step = left > 0 && left <= 3_600_000 ? 1000 : 60_000;
            timer = window.setTimeout(look, step - (at.getTime() % step));
        };
        look();
        document.addEventListener("visibilitychange", look);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", look);
        };
    }, []);
    return now;
}

export function NewYearChip({
    design,
    hiddenYear,
    mutedPacks,
    calendar
}: {
    design: core.NewYearDesign;
    /** The year whose countdown this account put away, 0 for none. */
    hiddenYear: number;
    /** A New Year pack turned off hides the countdown too. */
    mutedPacks: readonly string[];
    calendar: core.SeasonCalendar;
}) {
    const t = useTranslations("nav");
    const now = useClock();
    const [hidden, setHidden] = useState(hiddenYear);
    // The account's choice can change under it: the switch on Preferences.
    useEffect(() => setHidden(hiddenYear), [hiddenYear]);

    if (!now || !core.seasonsOn(now, calendar).includes("newYear")) return null;
    const year = countdownYear(now);
    if (hidden === year || mutedPacks.includes(core.packKey("newYear", now, calendar))) return null;

    const left = Math.ceil((new Date(year, 0, 1).getTime() - now.getTime()) / 1000);
    const greeting = left <= 0;
    const days = Math.floor(left / 86_400);
    const hours = Math.floor(left / 3600) % 24;
    const minutes = Math.floor(left / 60) % 60;
    const clock = `${minutes}:${String(left % 60).padStart(2, "0")}`;
    const full = greeting
        ? String(year)
        : left < 3600
          ? clock
          : days
            ? t("newYear.chip.daysLeft", { days, hours, minutes })
            : t("newYear.chip.hoursLeft", { hours, minutes });
    // A phone's bar has room for the largest unit only.
    const short =
        greeting || left < 3600
            ? full
            : days
              ? t("newYear.chip.days", { days })
              : t("newYear.chip.hours", { hours });
    const title = greeting
        ? t("newYear.greeting", { year: String(year) })
        : t("newYear.countdown", { year: String(year) });
    const label = greeting ? title : t("newYear.chip.label", { year: String(year), time: full });

    function hide() {
        setHidden(year);
        void hideCountdownAction(year)
            .then((result) => {
                if (result.error) setHidden(hiddenYear);
            })
            .catch(() => setHidden(hiddenYear));
    }

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-new-year-chip={greeting ? "greeting" : "countdown"}
                    aria-label={label}
                    title={label}
                    className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border px-2 text-xs font-medium tabular-nums text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <PartyPopper
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-[hsl(var(--season-a))]"
                    />
                    <span className="tb-sm:hidden">{short}</span>
                    <span className="hidden tb-sm:inline">{full}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-3">
                <Sky design={design} year={String(year)} title={title} clock={greeting ? "" : full} />
                <label className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0">{t("newYear.chip.hide")}</span>
                    <Switch checked={false} onChange={hide} aria-label={t("newYear.chip.hide")} />
                </label>
            </PopoverContent>
        </Popover>
    );
}

/** The night sky with the year drawn in it; a press sends a firework up. */
function Sky({
    design,
    year,
    title,
    clock
}: {
    design: core.NewYearDesign;
    year: string;
    title: string;
    /** The time left, empty once the year is here. */
    clock: string;
}) {
    const t = useTranslations("nav");
    const [reduced] = useState(
        () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    );
    const { bursts, launch } = useFireworks(design, true, reduced);
    return (
        <button
            type="button"
            title={t("newYear.tapHint")}
            onPointerDown={(event) => {
                // On the press, not the release, so the rocket answers at once.
                if (event.button !== 0) return;
                const box = event.currentTarget.getBoundingClientRect();
                launch(
                    (event.clientX - box.left) / Math.max(1, box.width),
                    (event.clientY - box.top) / Math.max(1, box.height)
                );
            }}
            onClick={(event) => {
                // A keyboard press has no place of its own: the middle. A pointer
                // already launched on its press.
                if (!event.detail) launch(0.5, 0.3);
            }}
            className="new-year-sky relative flex flex-col items-center gap-2 overflow-hidden rounded-lg p-4 text-center text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {bursts.map((burst) => (
                <Firework key={burst.id} burst={burst} />
            ))}
            <NewYearArt value={year} design={design} label={year} className="h-20 w-full" />
            <span className="text-sm font-medium">{title}</span>
            {clock ? <span className="text-2xl font-semibold tabular-nums">{clock}</span> : null}
            <span className="text-xs text-white/60">{t("newYear.tapHint")}</span>
        </button>
    );
}
