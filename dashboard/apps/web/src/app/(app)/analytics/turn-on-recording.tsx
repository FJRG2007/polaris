"use client";

/**
 * The "Turn on" of an empty heatmaps or recordings screen: it switches the feature on
 * for the site right there, instead of sending the person to Settings to find the
 * same switch. Somebody who can look but not change the site sees why it is off and
 * who can turn it on, never a button that answers with a refusal.
 */

import { useState } from "react";
import { Power } from "lucide-react";
import { Button } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { turnOnCollectingAction, turnOnRecordingAction, type RecordingState } from "./recording-actions";

export function TurnOnRecording({
    scope,
    siteId,
    feature,
    state,
    onOn,
    label
}: {
    scope: string;
    siteId: string;
    feature: "heatmaps" | "replay";
    state: RecordingState;
    onOn: (next: RecordingState) => void;
    label: string;
}) {
    const t = useTranslations("analytics");
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);

    if (!state.canEdit)
        return <p className="text-xs text-foreground-subtle">{t("recording.askEditor")}</p>;

    const turnOn = async () => {
        if (busy) return;
        setBusy(true);
        setFailed(null);
        const result = await turnOnRecordingAction({
            scopeType: scope,
            scopeId: siteId,
            feature
        }).catch(() => ({
            error: t("recording.failed")
        }));
        setBusy(false);
        if (result.error) setFailed(result.error);
        else onOn({ ...state, [feature]: true, collecting: true });
    };

    return (
        <div className="flex min-w-0 flex-col items-center gap-2">
            <Button type="button" size="sm" aria-disabled={busy} onClick={() => void turnOn()}>
                <Power aria-hidden />
                {busy ? t("recording.turningOn") : label}
            </Button>
            {failed ? (
                <p role="alert" className="text-xs text-danger-ink">
                    {failed}
                </p>
            ) : null}
        </div>
    );
}

/**
 * Shown above a heatmaps or recordings screen whose feature is on while the site
 * refuses the script's beats: nothing can arrive until collecting is on, so the screen
 * says so and offers the button that fixes it (or who can, when the reader cannot).
 */
export function CollectingOff({
    scope,
    siteId,
    state,
    onOn
}: {
    scope: string;
    siteId: string;
    state: RecordingState;
    onOn: (next: RecordingState) => void;
}) {
    const t = useTranslations("analytics");
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    if (state.collecting || !(state.heatmaps || state.replay)) return null;

    const turnOn = async () => {
        if (busy) return;
        setBusy(true);
        setFailed(null);
        const result = await turnOnCollectingAction({ scopeType: scope, scopeId: siteId }).catch(
            () => ({ error: t("recording.failed") })
        );
        setBusy(false);
        if (result.error) setFailed(result.error);
        else onOn({ ...state, collecting: true });
    };

    return (
        <div role="status" className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-warning-edge bg-warning-soft px-3 py-2">
            <p className="min-w-0 flex-1 basis-60 text-sm">{t("recording.collectingOff")}</p>
            {state.canEdit ? (
                <Button type="button" size="sm" aria-disabled={busy} onClick={() => void turnOn()}>
                    <Power aria-hidden />
                    {busy ? t("recording.turningOn") : t("recording.turnOnCollecting")}
                </Button>
            ) : (
                <p className="text-xs text-foreground-subtle">{t("recording.askEditor")}</p>
            )}
            {failed ? (
                <p role="alert" className="w-full text-xs text-danger-ink">
                    {failed}
                </p>
            ) : null}
        </div>
    );
}
