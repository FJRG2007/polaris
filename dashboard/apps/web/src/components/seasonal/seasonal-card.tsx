"use client";

/**
 * The season's sound packs, on Preferences: one switch for each season in force,
 * named after it, that turns that pack off for this account until it ends - the
 * way Discord offers its Halloween sound pack. Saved the moment it moves and put
 * back if the save is refused.
 *
 * There is nothing else to choose: Polaris runs the packs on their dates, and
 * the decoration follows the operator's switch alone. Outside a season, or with
 * that switch off, there is no pack to turn off and the card is not drawn.
 */

import { Play } from "lucide-react";
import * as core from "@polaris/core";
import { playCallSound } from "@/lib/call-sounds";
import { useEffect, useState, useTransition } from "react";
import { playChimeOf } from "@/lib/notification-sound";
import { useDisplayFormat } from "@/components/display-format";
import { SEASON_ICONS } from "./seasonal-frame";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CardHeader, CardTitle, Switch } from "@polaris/ui";
import { countdownYear } from "./new-year-chip";
import {
    hideCountdownAction,
    saveSeasonalAction
} from "@/app/(app)/account/preferences/seasonal-actions";

export function SeasonalCard({
    allowed,
    initial,
    calendar,
    countdownChip = false,
    countdownHidden = 0
}: {
    allowed: boolean;
    initial: core.SeasonalChoice;
    /** The deployment's calendar (`seasonCalendar`). */
    calendar: core.SeasonCalendar;
    /** Whether the operator shows the New Year countdown all season. */
    countdownChip?: boolean;
    /** The year whose countdown this account put away. */
    countdownHidden?: number;
}) {
    const t = useTranslations("account");
    const format = useDisplayFormat();
    const [choice, setChoice] = useState(initial);
    const [error, setError] = useState("");
    const [hidden, setHidden] = useState(countdownHidden);
    const [, startSaving] = useTransition();
    // The reader's date, taken once the page is in the browser: the server has
    // no idea what day it is where they are, and a guess would be redrawn.
    const [now, setNow] = useState<Date | null>(null);
    useEffect(() => setNow(new Date()), []);

    const packs = now
        ? core.seasonsOn(now, calendar).map((season) => ({
              season,
              key: core.packKey(season, now, calendar),
              lastDay: core.packLastDay(now, calendar, season)!
          }))
        : [];
    if (!allowed || !packs.length) return null;
    const year =
        countdownChip && packs.some((each) => each.season === "newYear") ? countdownYear(now!) : 0;

    function changeCountdown(shown: boolean) {
        const before = hidden;
        const next = shown ? 0 : year;
        setHidden(next);
        setError("");
        startSaving(async () => {
            const result = await hideCountdownAction(next).catch(() => ({
                error: t("seasonal.notSaved")
            }));
            if (!result.error) return;
            setError(result.error);
            setHidden(before);
        });
    }

    function change(pack: string, next: boolean) {
        const before = choice;
        // Only the packs in force are kept: a run that ended says nothing now.
        const mutedPacks = packs
            .map((each) => each.key)
            .filter((key) => (key === pack ? !next : before.mutedPacks.includes(key)));
        setChoice({ mutedPacks });
        setError("");
        startSaving(async () => {
            const result = await saveSeasonalAction({ mutedPacks }).catch(() => ({
                error: t("seasonal.notSaved"),
                choice: undefined
            }));
            if (result.error) {
                setError(result.error);
                setChoice(before);
            }
        });
    }

    function preview(season: core.Season) {
        playChimeOf(season);
        // The ring after the chime has finished, as it would arrive.
        window.setTimeout(() => playCallSound("ring", season), 600);
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("seasonal.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {packs.map(({ season, key, lastDay }) => {
                    const name = t(`seasonal.names.${season}`);
                    const Icon = SEASON_ICONS[season];
                    return (
                        <div key={season} className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-start gap-2">
                                <Icon
                                    aria-hidden="true"
                                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                />
                                <div className="min-w-0">
                                    <p className="text-sm font-medium">
                                        {t("seasonal.pack", { season: name })}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {t("seasonal.packHint", { date: format.date(lastDay) })}
                                    </p>
                                </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => preview(season)}
                                    aria-label={t("seasonal.preview", { season: name })}
                                    title={t("seasonal.preview", { season: name })}
                                >
                                    <Play aria-hidden="true" className="size-3.5" />
                                </Button>
                                <Switch
                                    checked={!choice.mutedPacks.includes(key)}
                                    onChange={(next) => change(key, next)}
                                    aria-label={t("seasonal.pack", { season: name })}
                                />
                            </div>
                        </div>
                    );
                })}
                {year ? (
                    <label className="flex items-center justify-between gap-3">
                        <span className="min-w-0 text-sm">{t("seasonal.countdown")}</span>
                        <Switch
                            checked={hidden !== year}
                            onChange={changeCountdown}
                            aria-label={t("seasonal.countdown")}
                        />
                    </label>
                ) : null}
                {error ? (
                    <p role="alert" className="text-xs text-danger">
                        {error}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}
