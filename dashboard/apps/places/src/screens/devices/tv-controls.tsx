"use client";

/**
 * A television's remote: power, a d-pad, back and home, volume, play and pause,
 * the input to show and the app to open, and what it says it is doing.
 *
 * Every button is a key press (`tv-kinds`) sent the way an automation's would be,
 * so what works here works from a rule or a deck button. Presses are not held
 * back while one is in flight: volume is pressed three times in a row, and the
 * TV is what decides how fast it can take them.
 */

import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    CornerUpLeft,
    FastForward,
    House,
    Menu,
    Play,
    Rewind,
    Volume1,
    Volume2,
    VolumeX
} from "lucide-react";
import type { ReactNode } from "react";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { Button, Select, cn } from "@polaris/ui";
import { controlReason, DeviceSwitch } from "./device-switch";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";

const INPUT_LABELS: Readonly<Record<(typeof kinds.TV_INPUT_KEYS)[number], string>> = {
    input_tv: "devicePanel.tv.inputs.tv",
    input_hdmi1: "devicePanel.tv.inputs.hdmi1",
    input_hdmi2: "devicePanel.tv.inputs.hdmi2",
    input_hdmi3: "devicePanel.tv.inputs.hdmi3",
    input_hdmi4: "devicePanel.tv.inputs.hdmi4"
};

/** The keys the pad draws as buttons: channels are left to automations, and the
 *  inputs are picked from their own list. */
type PadKey = Exclude<kinds.TvKey, "channel_up" | "channel_down" | (typeof kinds.TV_INPUT_KEYS)[number]>;

export function TvControls({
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
    detailed?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    const power = <DeviceSwitch device={device} canControl={canControl} busy={busy !== null} onAct={onAct} />;
    if (!detailed) return <div className={className}>{power}</div>;

    const reason = controlReason(device, canControl, t);
    const disabled = reason !== "";
    const press = (key: kinds.TvKey) => onAct("press", { action: "press", key });
    const key = (name: PadKey, icon: ReactNode, extra?: string) => (
        <Button
            type="button"
            variant="secondary"
            size="icon"
            disabled={disabled}
            title={reason || t(`devicePanel.tv.keys.${name}`)}
            aria-label={t(`devicePanel.tv.keys.${name}`)}
            onClick={() => press(name)}
            className={cn("size-10", extra)}
        >
            {icon}
        </Button>
    );

    const apps = device.profile?.properties.find((entry) => entry.id === kinds.TV_PROPERTY.app) ?? null;
    const readings = (device.profile?.properties ?? []).filter(
        (entry) => entry.readable && !entry.writable && entry.id !== kinds.TV_PROPERTY.muted
    );
    const muted = device.profile?.properties.find((entry) => entry.id === kinds.TV_PROPERTY.muted)?.value === true;

    return (
        <div className={cn("flex min-w-0 flex-col gap-4", className)}>
            {power}
            <div className="grid w-fit grid-cols-3 gap-2 self-center" title={reason || undefined}>
                {key("back", <CornerUpLeft className="size-4" />)}
                {key("up", <ArrowUp className="size-4" />)}
                {key("home", <House className="size-4" />)}
                {key("left", <ArrowLeft className="size-4" />)}
                <Button
                    type="button"
                    size="icon"
                    disabled={disabled}
                    title={reason || t("devicePanel.tv.keys.ok")}
                    aria-label={t("devicePanel.tv.keys.ok")}
                    onClick={() => press("ok")}
                    className="size-10"
                >
                    {t("devicePanel.tv.ok")}
                </Button>
                {key("right", <ArrowRight className="size-4" />)}
                {key("menu", <Menu className="size-4" />)}
                {key("down", <ArrowDown className="size-4" />)}
                {key("play_pause", <Play className="size-4" />)}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2" title={reason || undefined}>
                {key("volume_down", <Volume1 className="size-4" />)}
                {key("mute", muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />)}
                {key("volume_up", <Volume2 className="size-4" />)}
                {key("rewind", <Rewind className="size-4" />)}
                {key("forward", <FastForward className="size-4" />)}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                    <span className="min-w-0 flex-1 truncate">{t("devicePanel.tv.input")}</span>
                    <Select
                        value=""
                        placeholder={t("devicePanel.tv.inputPlaceholder")}
                        disabled={disabled}
                        aria-label={t("devicePanel.tv.input")}
                        className="w-44 max-w-full shrink-0"
                        options={kinds.TV_INPUT_KEYS.map((input) => ({ value: input, label: t(INPUT_LABELS[input] as never) }))}
                        onValueChange={(picked) => {
                            const input = kinds.TV_INPUT_KEYS.find((entry) => entry === picked);
                            if (input) press(input);
                        }}
                    />
                </div>
                {apps && apps.choices.length > 0 && (
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                        <span className="min-w-0 flex-1 truncate">{t("devicePanel.tv.app")}</span>
                        <Select
                            value={apps.value === null ? "" : String(apps.value)}
                            placeholder={t("devicePanel.tv.appPlaceholder")}
                            disabled={disabled}
                            aria-label={t("devicePanel.tv.app")}
                            className="w-44 max-w-full shrink-0"
                            options={apps.choices.map((choice) => ({
                                value: String(choice),
                                label: kinds.profileValueText(apps, choice, t)
                            }))}
                            onValueChange={(picked) => {
                                if (picked && picked !== apps.value) onAct("launch", { action: "launch", app: picked });
                            }}
                        />
                    </div>
                )}
            </div>
            {readings.length > 0 && (
                <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                    {readings.map((property) => {
                        const label = kinds.propertyLabel(property, t);
                        const value = kinds.profileValueText(property, property.value, t);
                        return (
                            <div key={property.id} className="contents">
                                <dt className="min-w-0 truncate text-muted-foreground" title={label}>
                                    {label}
                                </dt>
                                <dd className="min-w-0 truncate text-end tabular-nums" title={value}>
                                    {value}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            )}
        </div>
    );
}
