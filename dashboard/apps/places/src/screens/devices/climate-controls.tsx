"use client";

/**
 * An air conditioner's controls: its power, what it is doing, the temperature it
 * is aiming for, its fan, and - in the panel - whichever extras it has.
 *
 * Every one of them moves the moment it is used. The screen above applies the
 * change to the device before the answer arrives and puts it back if the answer
 * is a refusal, so these read the device and nothing else. The temperature is
 * its own control (`TemperatureTarget`), dragged or typed - a thermostat dial in
 * the panel, a slider in the row - and the mode is a row of large icon buttons,
 * as on Home Assistant's climate dialog and the Google Home thermostat.
 *
 * The panel is laid out as the maker's app is: modes, speeds (with quiet and
 * turbo among them where the unit treats them as speeds), the wind direction,
 * a grid of the extras and the unit's temperature scale. Each press is one
 * command.
 *
 * What a unit can be set to is the unit's own - the modes it has, its range and
 * its step, the extras it was built with - so nothing here offers a choice the
 * unit would refuse. When it cannot be operated at all the controls stay where
 * they are, showing its settings, and say why.
 */

import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { Droplet, Fan, Flame, Snowflake, Thermometer, VolumeX, Zap } from "lucide-react";
import { SegmentedControl, Select, cn } from "@polaris/ui";
import { DirectionPicker, OPTION_ICONS, SpeedBars, TILE_GRID, Tile } from "./climate-tiles";
import { useId } from "react";
import { DeviceSwitch, controlReason } from "./device-switch";
import { TemperatureTarget } from "./temperature-target";
import type { DialTone } from "./controls/thermostat-dial";
import type { LucideIcon } from "lucide-react";
import type { ClimateCommand, DeviceAction, DeviceView } from "../../lib/device-kinds";

const MODE_ICONS: Readonly<Record<kinds.ClimateMode, LucideIcon>> = {
    cool: Snowflake,
    heat: Flame,
    dry: Droplet,
    fan: Fan,
    auto: Thermometer
};

const MODE_TONES: Readonly<Record<kinds.ClimateMode, DialTone>> = {
    cool: "cool",
    heat: "heat",
    dry: "dry",
    fan: "idle",
    auto: "auto"
};

export function ClimateControls({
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
    onAct: (action: DeviceAction, command?: ClimateCommand) => void;
    /** The panel's version: labeled, with the extras. The row keeps to what is
     *  reached for every day. */
    detailed?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    const reasonId = useId();
    const climate = device.climate ?? null;
    const reason = controlReason(device, canControl, t);
    const locked = reason !== "";

    const describedBy = locked ? reasonId : undefined;
    const reasonNote = locked ? (
        <span id={reasonId} className="sr-only">
            {reason}
        </span>
    ) : null;

    if (!climate) {
        return (
            <div className={cn("flex flex-wrap items-center gap-2", className)}>
                <DeviceSwitch
                    device={device}
                    canControl={canControl}
                    busy={busy !== null}
                    onAct={(action) => onAct(action)}
                />
                {detailed && (
                    <p className="text-xs text-muted-foreground">
                        {t(
                            device.online
                                ? "devicePanel.climate.unknown"
                                : "devicePanel.climate.offline"
                        )}
                    </p>
                )}
            </div>
        );
    }

    const disabled = locked || busy !== null;
    const label = (text: string) =>
        detailed ? <span className="text-xs text-muted-foreground">{text}</span> : null;

    const current = climate.current !== null && (
        <span
            className="inline-flex shrink-0 items-center gap-1 text-sm tabular-nums text-muted-foreground"
            title={t("devicePanel.climate.room")}
        >
            <Thermometer className="size-4 shrink-0" aria-hidden="true" />
            <span className="sr-only">{t("devicePanel.climate.room")}</span>
            {kinds.temperatureText(climate.current, climate.unit)}
        </span>
    );

    const mode = climate.modes.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1" title={reason || undefined}>
            {label(t("devicePanel.climate.mode"))}
            <SegmentedControl
                size="lg"
                value={climate.mode}
                aria-label={t("devicePanel.climate.modeName", { name: device.name })}
                className={detailed ? "w-full" : undefined}
                options={climate.modes.map((value) => {
                    const Icon = MODE_ICONS[value];
                    const text = kinds.climateModeText(value, t);
                    return {
                        value,
                        disabled,
                        title: text,
                        label: (
                            <>
                                <Icon className="size-5 shrink-0" aria-hidden="true" />
                                {/* The row has room for the icons; the name is
                                    still each button's own, read aloud. */}
                                <span className={detailed ? undefined : "sr-only"}>{text}</span>
                            </>
                        )
                    };
                })}
                onValueChange={(next) => {
                    if (next !== climate.mode) onAct("set-mode", { action: "set-mode", mode: next });
                }}
            />
        </div>
    );

    const target = (
        <div
            className={cn("flex min-w-0 flex-col gap-1", detailed && "w-full")}
            title={reason || undefined}
        >
            {!detailed && label(t("devicePanel.climate.target"))}
            <TemperatureTarget
                name={device.name}
                settings={climate}
                disabled={disabled}
                describedBy={describedBy}
                variant={detailed ? "dial" : "row"}
                tone={device.state === "off" || !climate.mode ? "idle" : MODE_TONES[climate.mode]}
                current={climate.current}
                onSet={(value) =>
                    onAct("set-temperature", { action: "set-temperature", target: value })
                }
            />
        </div>
    );

    const fanName = t("devicePanel.climate.fanName", { name: device.name });
    // Where picking one drops the others, quiet and turbo are speeds too.
    const speedOptions = climate.batch
        ? (["quiet", "turbo"] as const).filter((option) => climate.options[option] !== undefined)
        : [];
    const speed: string | null =
        speedOptions.find((option) => climate.options[option] === true) ?? climate.fan;
    const pickFan = (value: string) => {
        const option = speedOptions.find((entry) => entry === value);
        if (option) {
            if (value !== speed) onAct("set-option", { action: "set-option", option, on: true });
            return;
        }
        const next = kinds.CLIMATE_FANS.find((entry) => entry === value);
        if (next && next !== speed) onAct("set-fan", { action: "set-fan", fan: next });
    };
    const fanOptions = climate.fans.map((value) => ({
        value: value as string,
        label: kinds.climateFanText(value, t)
    }));
    const speedSegments = [
        ...fanOptions.map((option, index) => ({
            ...option,
            icon:
                option.value === "auto" ? (
                    <Fan className="size-5 shrink-0" aria-hidden="true" />
                ) : (
                    <SpeedBars level={kinds.CLIMATE_FANS.indexOf(climate.fans[index]!)} />
                )
        })),
        ...speedOptions.map((option) => ({
            value: option as string,
            label: kinds.climateOptionText(option, t),
            icon:
                option === "quiet" ? (
                    <VolumeX className="size-5 shrink-0" aria-hidden="true" />
                ) : (
                    <Zap className="size-5 shrink-0" aria-hidden="true" />
                )
        }))
    ];
    const fan = climate.fans.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1" title={reason || undefined}>
            {label(t("devicePanel.climate.fan"))}
            {detailed ? (
                <SegmentedControl
                    size="lg"
                    value={speed}
                    aria-label={fanName}
                    className="w-full"
                    options={speedSegments.map((option) => ({
                        value: option.value,
                        title: option.label,
                        disabled,
                        label: (
                            <>
                                {option.icon}
                                <span>{option.label}</span>
                            </>
                        )
                    }))}
                    onValueChange={pickFan}
                />
            ) : (
                <Select
                    value={climate.fan ?? ""}
                    disabled={disabled}
                    aria-label={fanName}
                    className="w-32"
                    options={fanOptions}
                    onValueChange={pickFan}
                />
            )}
        </div>
    );

    // What has its own control above is not drawn again as a tile.
    const extras = kinds.CLIMATE_OPTIONS.filter(
        (option) =>
            climate.options[option] !== undefined &&
            option !== "fahrenheit" &&
            !(option === "swing" && climate.swings?.vertical !== undefined) &&
            !(speedOptions as readonly string[]).includes(option)
    );
    const directions = kinds.CLIMATE_AXES.filter((axis) => climate.swings?.[axis] !== undefined);

    return (
        <div className={cn("flex flex-col gap-3", className)}>
            {detailed ? (
                <>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <DeviceSwitch
                            device={device}
                            canControl={canControl}
                            busy={busy !== null}
                            onAct={(action) => onAct(action)}
                            className="h-8"
                        />
                        {reasonNote}
                    </div>
                    {target}
                    {mode}
                    {fan}
                </>
            ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <DeviceSwitch
                        device={device}
                        canControl={canControl}
                        busy={busy !== null}
                        onAct={(action) => onAct(action)}
                    />
                    {current}
                    {mode}
                    {target}
                    {fan}
                    {reasonNote}
                </div>
            )}
            {detailed &&
                directions.map((axis) => (
                    <DirectionPicker
                        key={axis}
                        axis={axis}
                        value={climate.swings?.[axis] ?? null}
                        disabled={disabled}
                        legend={t(`devicePanel.climate.${axis}`)}
                        name={t("devicePanel.climate.directionName", {
                            axis: t(`devicePanel.climate.${axis}`),
                            name: device.name
                        })}
                        positionText={(position) => kinds.climatePositionText(position, t)}
                        onPick={(position) =>
                            onAct("set-swing", { action: "set-swing", axis, position })
                        }
                    />
                ))}
            {detailed && extras.length > 0 && (
                <fieldset className="flex min-w-0 flex-col" aria-describedby={describedBy}>
                    <legend className="mb-1 text-xs text-muted-foreground">
                        {t("devicePanel.climate.extras")}
                    </legend>
                    <div className={TILE_GRID} title={reason || undefined}>
                        {extras.map((option) => {
                            const Icon = OPTION_ICONS[option];
                            const on = climate.options[option] === true;
                            const text = kinds.climateOptionText(option, t);
                            return (
                                <Tile
                                    key={option}
                                    pressed={on}
                                    disabled={disabled}
                                    label={text}
                                    name={t("devicePanel.climate.optionName", {
                                        option: text,
                                        name: device.name
                                    })}
                                    icon={<Icon className="size-5 shrink-0" aria-hidden="true" />}
                                    onPress={() =>
                                        onAct("set-option", {
                                            action: "set-option",
                                            option,
                                            on: !on
                                        })
                                    }
                                />
                            );
                        })}
                    </div>
                </fieldset>
            )}
            {detailed && climate.options.fahrenheit !== undefined && (
                <div className="flex min-w-0 flex-col gap-1" title={reason || undefined}>
                    {label(t("devicePanel.climate.units"))}
                    <SegmentedControl
                        value={climate.options.fahrenheit ? "F" : "C"}
                        aria-label={t("devicePanel.climate.units")}
                        className="self-start"
                        options={kinds.CLIMATE_UNITS.map((value) => ({
                            value,
                            label: `\u00b0${value}`,
                            disabled
                        }))}
                        onValueChange={(next) => {
                            const on = next === "F";
                            if (on !== climate.options.fahrenheit)
                                onAct("set-option", {
                                    action: "set-option",
                                    option: "fahrenheit",
                                    on
                                });
                        }}
                    />
                </div>
            )}
        </div>
    );
}
