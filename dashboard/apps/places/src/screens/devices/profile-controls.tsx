"use client";

/**
 * An appliance that describes itself (`profile-kinds`): its power switch, then
 * every property its profile says can be set, then what it reports.
 *
 * Nothing here knows a model. Each property is drawn from its own type: a set
 * of words is a picker, or a row of buttons where it can only be told (start,
 * stop); a yes or no is a switch; a range is a picker of its steps, or a number
 * field where there are too many to list; everything that can only be read is
 * a line of text. Every change lands on the screen at once and is put back if
 * the appliance refuses it (`useDeviceAct`).
 */

import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { useState, type ReactNode } from "react";
import { controlReason, DeviceSwitch } from "./device-switch";
import { Button, Input, Select, Switch, cn } from "@polaris/ui";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";

/** More steps than this and a range is typed rather than picked from a list. */
const MAX_LISTED_STEPS = 60;

function rangeSteps(range: NonNullable<kinds.ProfileProperty["range"]>): number[] | null {
    const count = Math.floor((range.max - range.min) / range.step) + 1;
    if (count > MAX_LISTED_STEPS) return null;
    return Array.from({ length: count }, (_, index) => {
        const value = range.min + index * range.step;
        return Math.round(value * 1000) / 1000;
    });
}

export function ProfileControls({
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
    const view = device.profile ?? null;
    const kind = kinds.deviceKind(device.kind);
    const switched = kind === "machine" || (kind === "speaker" && Boolean(view?.power));
    const power = switched ? (
        <DeviceSwitch device={device} canControl={canControl} busy={busy !== null} onAct={onAct} />
    ) : null;
    if (!detailed) return power ? <div className={className}>{power}</div> : null;

    const reason = controlReason(device, canControl, t);
    const disabled = reason !== "" || busy !== null;
    const set = (property: kinds.ProfileProperty, value: kinds.ProfileValue) =>
        onAct("set-option", {
            action: "set-option",
            setting: "profile",
            property: property.id,
            value
        });
    const controls = view ? kinds.profileControls(view) : [];
    const readings = view ? kinds.profileReadings(view) : [];

    const row = (property: kinds.ProfileProperty, control: ReactNode) => {
        const label = kinds.propertyLabel(property, t);
        return (
            <div
                key={property.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm"
                title={reason || undefined}
            >
                <span className="min-w-0 flex-1 truncate" title={label}>
                    {label}
                </span>
                {control}
            </div>
        );
    };

    return (
        <div className={cn("flex min-w-0 flex-col gap-3", className)}>
            {power}
            {view === null || controls.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("devicePanel.profile.none")}</p>
            ) : (
                <section className="flex min-w-0 flex-col gap-2">
                    <h4 className="text-xs font-medium text-muted-foreground">
                        {t("devicePanel.profile.title")}
                    </h4>
                    {controls.map((property) =>
                        row(
                            property,
                            <PropertyControl
                                property={property}
                                disabled={disabled}
                                onSet={(value) => set(property, value)}
                            />
                        )
                    )}
                </section>
            )}
            {readings.length > 0 && (
                <section className="flex min-w-0 flex-col gap-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                        {t("devicePanel.profile.readings")}
                    </h4>
                    <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                        {readings.map((property) => {
                            const label = kinds.propertyLabel(property, t);
                            const value = kinds.profileValueText(property, property.value, t);
                            return (
                                <div key={property.id} className="contents">
                                    <dt
                                        className="min-w-0 truncate text-muted-foreground"
                                        title={label}
                                    >
                                        {label}
                                    </dt>
                                    <dd
                                        className="min-w-0 truncate text-end tabular-nums"
                                        title={value}
                                    >
                                        {value}
                                    </dd>
                                </div>
                            );
                        })}
                    </dl>
                </section>
            )}
        </div>
    );
}

/** The one control a property gets, from its type. */
function PropertyControl({
    property,
    disabled,
    onSet
}: {
    property: kinds.ProfileProperty;
    disabled: boolean;
    onSet: (value: kinds.ProfileValue) => void;
}) {
    const t = usePlacesT();
    const label = kinds.propertyLabel(property, t);
    if (property.type === "boolean") {
        return (
            <Switch
                checked={property.value === true}
                disabled={disabled}
                aria-label={label}
                onChange={(on) => {
                    if (on !== property.value) onSet(on);
                }}
            />
        );
    }
    if (property.type === "enum" && !property.readable) {
        // Told rather than set: start, stop. A button per word.
        return (
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                {property.choices.map((choice) => (
                    <Button
                        key={String(choice)}
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => onSet(choice)}
                    >
                        {kinds.profileValueText(property, choice, t)}
                    </Button>
                ))}
            </div>
        );
    }
    if (property.type === "enum") {
        return (
            <Select
                value={property.value === null ? "" : String(property.value)}
                placeholder={t("devices.profile.notRead")}
                disabled={disabled}
                aria-label={label}
                className="w-44 max-w-full shrink-0"
                options={property.choices.map((choice) => ({
                    value: String(choice),
                    label: kinds.profileValueText(property, choice, t)
                }))}
                onValueChange={(picked) => {
                    const next = property.choices.find((choice) => String(choice) === picked);
                    if (next !== undefined && next !== property.value) onSet(next);
                }}
            />
        );
    }
    if (property.type === "range" && property.range) {
        const steps = rangeSteps(property.range);
        if (steps) {
            return (
                <Select
                    value={typeof property.value === "number" ? String(property.value) : ""}
                    placeholder={t("devices.profile.notRead")}
                    disabled={disabled}
                    aria-label={label}
                    className="w-32 max-w-full shrink-0"
                    options={steps.map((step) => ({
                        value: String(step),
                        label: kinds.profileValueText(property, step, t)
                    }))}
                    onValueChange={(picked) => {
                        const next = Number(picked);
                        if (Number.isFinite(next) && next !== property.value) onSet(next);
                    }}
                />
            );
        }
    }
    return <TypedValue property={property} disabled={disabled} label={label} onSet={onSet} />;
}

/** A number or a text typed and then sent, checked against the profile as it
 *  is typed so a value the appliance would refuse is never sent. */
function TypedValue({
    property,
    disabled,
    label,
    onSet
}: {
    property: kinds.ProfileProperty;
    disabled: boolean;
    label: string;
    onSet: (value: kinds.ProfileValue) => void;
}) {
    const t = usePlacesT();
    const numeric = property.type === "number" || property.type === "range";
    const shown = property.value === null ? "" : String(property.value);
    const [typed, setTyped] = useState(shown);
    const [seen, setSeen] = useState(shown);
    if (seen !== shown) {
        setSeen(shown);
        if (typed === seen) setTyped(shown);
    }
    const trimmed = typed.trim();
    const value: kinds.ProfileValue | null = numeric
        ? trimmed === "" || !Number.isFinite(Number(trimmed))
            ? null
            : Number(trimmed)
        : trimmed;
    const valid = value !== null && trimmed !== "" && kinds.acceptsValue(property, value);
    const changed = valid && value !== property.value;
    return (
        <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (changed && value !== null) onSet(value);
            }}
        >
            <Input
                value={typed}
                inputMode={numeric ? "decimal" : undefined}
                min={property.range?.min}
                max={property.range?.max}
                step={property.range?.step}
                type={numeric ? "number" : "text"}
                disabled={disabled}
                aria-label={t("devicePanel.profile.number", { name: label })}
                aria-invalid={trimmed !== "" && !valid}
                className={cn("w-28", trimmed !== "" && !valid && "border-danger-edge")}
                onChange={(event) => setTyped(event.target.value)}
            />
            <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={disabled || !changed}
                aria-disabled={disabled || !changed}
            >
                {t("devicePanel.profile.apply")}
            </Button>
        </form>
    );
}
