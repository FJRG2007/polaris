"use client";

/**
 * The slider every screen draws: a native range input with its value beside it.
 *
 * A bare range input says nothing about where it is - "Screen brightness" with a
 * thumb two thirds along is a guess - so the value is always shown, inline, and
 * follows the thumb while it is dragged. `format` is required for that reason:
 * the caller says what the number is ("70%", "250 ms", "1.5x"), and the same
 * words are what a screen reader hears (`aria-valuetext`).
 *
 * The label is tabular and as wide as the widest value the range can hold, so
 * the track does not move as the number grows a digit. A big drag-anywhere bar
 * for a device (brightness, a blind) is `ControlSlider`; this is the thin one.
 */

import { cn } from "../lib/cn";
import { useLocale } from "../i18n";
import { sliderFormat } from "../lib/slider-format";
import { useMemo, type InputHTMLAttributes } from "react";
import type { RangeUnit } from "@polaris/core/device-plugins";

export interface SliderProps
    extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "defaultValue" | "onChange" | "min" | "max" | "step" | "children"> {
    value: number;
    min: number;
    max: number;
    step?: number;
    /** Every value the thumb passes through, as it is dragged. */
    onValueChange: (value: number) => void;
    /** How the value reads beside the track and to a screen reader. */
    format: (value: number) => string;
    /** What a screen reader hears, when it should differ from `format`. */
    valueText?: (value: number) => string;
    /** The wrapper: width and layout. */
    className?: string;
    /** The track itself, to change its height or background. */
    inputClassName?: string;
    /** The value beside the track, to change its size or tone. */
    valueClassName?: string;
}

const TRACK =
    "h-1.5 w-full min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary disabled:cursor-not-allowed disabled:opacity-50";

export function Slider({
    value,
    min,
    max,
    step,
    onValueChange,
    format,
    valueText,
    className,
    inputClassName,
    valueClassName,
    ...rest
}: SliderProps) {
    const shown = format(value);
    // Wide enough for the longest value at either end, so the track stays put.
    const width = Math.max(format(min).length, format(max).length, shown.length);
    return (
        <span className={cn("flex min-w-0 items-center gap-2", className)}>
            <input
                {...rest}
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                aria-valuetext={(valueText ?? format)(value)}
                onChange={(event) => onValueChange(Number(event.target.value))}
                className={cn(TRACK, inputClassName)}
            />
            <span
                aria-hidden="true"
                data-slider-value=""
                className={cn("shrink-0 text-end text-xs tabular-nums text-muted-foreground", valueClassName)}
                style={{ minWidth: `${width}ch` }}
            >
                {shown}
            </span>
        </span>
    );
}

/** A `format` for a unit, in the reader's language. */
export function useSliderFormat(unit: RangeUnit | undefined): (value: number) => string {
    const locale = useLocale();
    return useMemo(() => sliderFormat(unit, locale), [unit, locale]);
}
