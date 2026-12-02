"use client";

/**
 * One switch per call sound, the way Discord lists them under Notifications >
 * Sounds. Each row can be heard before it is turned off. Kept on this device -
 * see `call-cue-prefs`.
 */

import { Volume2 } from "lucide-react";
import { CUE_SWITCH, type CueSound } from "@/lib/call-cues";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { playCallSound, type CallSound } from "@/lib/call-sounds";
import { CALL_CUES, setCallCue, useCallCuePrefs, type CallCue } from "@/lib/call-cue-prefs";
import { Card, CardBody, CardHeader, CardTitle, Switch, cn, settingType } from "@polaris/ui";

/** The sound each switch plays, for the preview button. */
const PREVIEW: Readonly<Record<CallCue, CallSound>> = {
    ...(Object.fromEntries(
        Object.entries(CUE_SWITCH).map(([sound, cue]) => [cue, sound as CueSound])
    ) as Record<Exclude<CallCue, "incomingRing" | "outgoingRing">, CueSound>),
    incomingRing: "ring",
    outgoingRing: "ringBack"
};

export function CallSoundsCard() {
    const t = useTranslations("accountNotifications");
    const prefs = useCallCuePrefs();

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("callSounds.title")}</CardTitle>
                <p className={settingType.hint}>{t("callSounds.description")}</p>
            </CardHeader>
            <CardBody className="p-0">
                <ul className="divide-y divide-border">
                    {CALL_CUES.map((cue) => {
                        const name = t(`callSounds.cues.${cue}`);
                        return (
                            <li key={cue} className="flex items-center justify-between gap-3 px-4 py-2.5">
                                <p className={cn(settingType.body, "min-w-0 truncate")} title={name}>
                                    {name}
                                </p>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                        type="button"
                                        aria-label={t("callSounds.hear", { name })}
                                        title={t("callSounds.hear", { name })}
                                        onClick={() => playCallSound(PREVIEW[cue])}
                                        className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <Volume2 className="size-4 shrink-0" />
                                    </button>
                                    <Switch
                                        checked={prefs[cue]}
                                        onChange={(on: boolean) => setCallCue(cue, on)}
                                        aria-label={name}
                                    />
                                </div>
                            </li>
                        );
                    })}
                </ul>
            </CardBody>
        </Card>
    );
}
