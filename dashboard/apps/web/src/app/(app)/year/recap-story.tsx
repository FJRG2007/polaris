"use client";

/** /year: asks for the numbers once the screen is up, then plays them. */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import * as core from "@polaris/core";
import { buildSlides } from "./slides";
import { useRouter } from "next/navigation";
import { StoryPlayer } from "./story-player";
import { ShareDialog } from "./share-dialog";
import type { CardContent } from "./share-card";
import type { RecapAnswer } from "@/lib/recap/service";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

export function RecapStory({ year, canSend }: { year: number | null; canSend: boolean }) {
    const t = useTranslations("year");
    const locale = useLocale();
    const router = useRouter();
    const [answer, setAnswer] = useState<RecapAnswer | null>(null);
    const [instance, setInstance] = useState<core.RecapInstanceStats | null | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const [error, setError] = useState("");
    const [worn, setWorn] = useState(false);
    const [card, setCard] = useState<CardContent | null>(null);
    const [run, setRun] = useState(0);
    const shownYear = year ?? core.latestRecapYear(new Date());

    const close = useCallback(() => router.push("/home"), [router]);

    const load = useCallback(() => {
        setFailed(false);
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        actions
            .loadRecapAction({ year: year ?? undefined, timeZone })
            .then(setAnswer)
            .catch(() => setFailed(true));
        if (shownYear === null) return setInstance(null);
        // The instance's totals are a slide of their own: without them the story still plays.
        actions
            .loadInstanceRecapAction(shownYear)
            .then(setInstance)
            .catch(() => setInstance(null));
    }, [year, shownYear]);

    useEffect(load, [load]);

    const setEnabled = async (enabled: boolean): Promise<void> => {
        setError("");
        const saved = await actions.setRecapEnabledAction(enabled).catch(() => false);
        if (!saved) return setError(t("optOutFailed"));
        setAnswer(enabled ? null : { state: "optedOut", year: shownYear ?? core.FIRST_RECAP_YEAR });
        if (enabled) load();
    };

    const message = (text: string, action?: { label: string; run: () => void }) => (
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
            <p className="text-sm text-muted-foreground">{text}</p>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-center gap-2">
                {action ? (
                    <ui.Button size="sm" onClick={action.run}>
                        {action.label}
                    </ui.Button>
                ) : null}
                <ui.Button size="sm" variant="ghost" onClick={close}>
                    {t("back")}
                </ui.Button>
            </div>
        </div>
    );

    if (failed) return message(t("loadFailed"), { label: t("retry"), run: load });
    if (!answer || instance === undefined)
        return (
            <div className="mx-auto flex min-h-[60vh] w-full max-w-md flex-col items-center justify-center gap-4 p-6">
                <ui.Skeleton className="h-4 w-1/2" />
                <ui.Skeleton className="h-16 w-3/4" />
                <ui.Skeleton className="h-40 w-full" />
            </div>
        );
    if (answer.state === "none") return message(t("nothing"));
    if (answer.state === "optedOut")
        return message(t("optedOut"), { label: t("optIn"), run: () => void setEnabled(true) });

    const { recap } = answer;
    const slides = buildSlides({
        t,
        locale,
        recap: core.recapEligible(recap.stats) ? recap : null,
        instance,
        year: recap.year,
        worn: worn || recap.worn,
        onOptOut: () => void setEnabled(false),
        onWear: () => {
            setError("");
            actions
                .wearRecapDecorationAction(recap.year)
                .then((saved) => (saved ? setWorn(true) : setError(t("type.wearFailed"))))
                .catch(() => setError(t("type.wearFailed")));
        },
        onShare: setCard,
        onReplay: () => setRun((value) => value + 1)
    });

    return (
        <>
            <StoryPlayer
                notice={error}
                key={run}
                slides={slides}
                locked={card !== null}
                onClose={close}
                labels={{
                    story: t("story"),
                    close: t("close"),
                    next: t("next"),
                    previous: t("previous"),
                    pause: t("pause"),
                    play: t("play"),
                    mute: t("mute"),
                    unmute: t("unmute"),
                    soundBlocked: t("soundBlocked"),
                    progress: (current, total) => t("progress", { current, total })
                }}
            />
            {card ? (
                <ShareDialog
                    year={recap.year}
                    card={card}
                    canSend={canSend}
                    onClose={() => setCard(null)}
                />
            ) : null}
        </>
    );
}
