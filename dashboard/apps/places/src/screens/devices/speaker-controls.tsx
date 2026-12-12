"use client";

/**
 * A soundbar's or a speaker's controls: its power, how loud it is, mute, and -
 * in the panel - what it plays from and its sound mode.
 *
 * Built like the purifier's (`air-controls.tsx`): every control moves the
 * moment it is used, the screen above puts it back if the unit refuses, and
 * the volume is a slider that sends the value it is let go on. Inputs and
 * modes are only the ones the unit says it has. When it cannot be operated at
 * all the controls stay, showing where it is, and say why.
 */

import { useId, useState } from "react";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { Volume2, VolumeX } from "lucide-react";
import { DeviceSwitch, controlReason } from "./device-switch";
import { Button, ControlSlider, Select, cn } from "@polaris/ui";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";

export function SpeakerControls({
    device,
    canControl,
    busy,
    onAct,
    detailed = false,
    className
}: {
    device: DeviceView;
    canControl: boolean;
    busy: DeviceAction | null;
    onAct: (action: DeviceAction, command?: DeviceCommand) => void;
    /** The panel's version: labeled, with the volume slider, input and mode. */
    detailed?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    const reasonId = useId();
    const speaker = device.speaker ?? null;
    const reason = controlReason(device, canControl, t);
    const locked = reason !== "";
    // The volume being dragged to, while it is held.
    const [liveVolume, setLiveVolume] = useState<number | null>(null);

    const switchControl = (
        <DeviceSwitch
            device={device}
            canControl={canControl}
            busy={busy !== null}
            onAct={(action) => onAct(action)}
            className={detailed ? "h-8" : undefined}
        />
    );

    if (!speaker) {
        return (
            <div className={cn("flex flex-wrap items-center gap-2", className)}>
                {switchControl}
                {detailed && (
                    <p className="text-xs text-muted-foreground">
                        {t("devicePanel.speaker.unknown")}
                    </p>
                )}
            </div>
        );
    }

    const disabled = locked || busy !== null;
    const describedBy = locked ? reasonId : undefined;
    const label = (text: string) =>
        detailed ? <span className="text-xs text-muted-foreground">{text}</span> : null;
    const muted = speaker.muted === true;
    const percent = kinds.volumePercent(speaker);
    const shown = liveVolume ?? speaker.volume;

    const mute = speaker.muted !== null && (
        <span title={reason || undefined}>
            <Button
                size="sm"
                variant="outline"
                aria-pressed={muted}
                disabled={disabled}
                aria-describedby={describedBy}
                aria-label={t(
                    muted ? "devicePanel.speaker.unmuteName" : "devicePanel.speaker.muteName",
                    {
                        name: device.name
                    }
                )}
                onClick={() => onAct("set-mute", { action: "set-mute", on: !muted })}
            >
                {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                {detailed && t(muted ? "devicePanel.speaker.unmute" : "devicePanel.speaker.mute")}
            </Button>
        </span>
    );

    const level = !detailed && percent !== null && (
        <span
            className="inline-flex shrink-0 items-center gap-1 text-sm tabular-nums text-muted-foreground"
            title={t("devicePanel.speaker.volume")}
        >
            <span className="sr-only">{t("devicePanel.speaker.volume")}: </span>
            {muted ? t("devicePanel.speaker.mutedShort") : `${percent}%`}
        </span>
    );

    const volumeName = t("devicePanel.speaker.volumeName", { name: device.name });
    const volume = detailed && kinds.hasVolume(speaker) && (
        <div className="flex w-full min-w-0 flex-col gap-1" title={reason || undefined}>
            <span className="text-xs text-muted-foreground">{t("devicePanel.speaker.volume")}</span>
            <div role="group" aria-label={volumeName} aria-describedby={describedBy}>
                <ControlSlider
                    min={speaker.min}
                    max={speaker.max}
                    step={1}
                    value={speaker.volume}
                    label={volumeName}
                    format={(value) => String(value)}
                    disabled={disabled}
                    describedBy={describedBy}
                    onLive={setLiveVolume}
                    onCommit={(next) => onAct("set-volume", { action: "set-volume", volume: next })}
                >
                    {muted ? (
                        <VolumeX className="size-4 shrink-0" aria-hidden="true" />
                    ) : (
                        <Volume2 className="size-4 shrink-0" aria-hidden="true" />
                    )}
                    <output aria-live="polite">{shown === null ? "-" : String(shown)}</output>
                </ControlSlider>
            </div>
        </div>
    );

    const input = speaker.inputs.length > 0 && (
        <label className="flex min-w-0 flex-col gap-1" title={reason || undefined}>
            {label(t("devicePanel.speaker.input"))}
            <Select
                value={speaker.input ?? ""}
                placeholder={t("devicePanel.speaker.noInput")}
                disabled={disabled}
                aria-label={t("devicePanel.speaker.inputName", { name: device.name })}
                className="w-40"
                options={speaker.inputs.map((value) => ({
                    value,
                    label: kinds.speakerInputText(value, t)
                }))}
                onValueChange={(value) => {
                    if (value && value !== speaker.input)
                        onAct("set-input", { action: "set-input", input: value });
                }}
            />
        </label>
    );

    const sound = detailed && speaker.sounds.length > 0 && (
        <label className="flex min-w-0 flex-col gap-1" title={reason || undefined}>
            {label(t("devicePanel.speaker.sound"))}
            <Select
                value={speaker.sound ?? ""}
                placeholder={t("devicePanel.speaker.noSound")}
                disabled={disabled}
                aria-label={t("devicePanel.speaker.soundName", { name: device.name })}
                className="w-40"
                options={speaker.sounds.map((value) => ({
                    value,
                    label: kinds.speakerSoundText(value, t)
                }))}
                onValueChange={(value) => {
                    if (value && value !== speaker.sound)
                        onAct("set-sound", { action: "set-sound", sound: value });
                }}
            />
        </label>
    );

    return (
        <div className={cn("flex flex-col gap-3", className)}>
            <div
                className={cn(
                    "flex flex-wrap gap-x-3 gap-y-2",
                    detailed ? "items-end" : "items-center"
                )}
            >
                {switchControl}
                {level}
                {mute}
                {detailed && input}
                {detailed && sound}
                {locked && (
                    <span id={reasonId} className="sr-only">
                        {reason}
                    </span>
                )}
            </div>
            {volume}
        </div>
    );
}
