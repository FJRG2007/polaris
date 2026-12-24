/**
 * How a slider's value reads beside it: "70%", "250 ms", "-12 dB", "1.5x".
 * Units with a word in them ("5 sec", "5 s") come from `Intl`, so they are in
 * the reader's language without a catalog entry; the rest are symbols every
 * language writes the same way.
 */

import type { RangeUnit } from "@polaris/core/device-plugins";

const formats = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
    const key = `${locale}|${JSON.stringify(options)}`;
    let found = formats.get(key);
    if (!found) {
        found = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, ...options });
        formats.set(key, found);
    }
    return found;
}

/** `value` in `unit`, or the bare number when the unit is not known. */
export function formatSliderValue(value: number, unit: RangeUnit | undefined, locale: string): string {
    switch (unit) {
        case "percent":
            return numberFormat(locale, { style: "unit", unit: "percent", unitDisplay: "short" }).format(value);
        case "seconds":
            return numberFormat(locale, { style: "unit", unit: "second", unitDisplay: "short" }).format(value);
        case "milliseconds":
            return numberFormat(locale, { style: "unit", unit: "millisecond", unitDisplay: "short" }).format(value);
        case "degrees":
            return numberFormat(locale, { style: "unit", unit: "degree", unitDisplay: "narrow" }).format(value);
        case "decibels":
            return `${numberFormat(locale, {}).format(value)} dB`;
        case "times":
            return `${numberFormat(locale, {}).format(value)}x`;
        case "pixels":
            return `${numberFormat(locale, {}).format(value)} px`;
        default:
            return numberFormat(locale, {}).format(value);
    }
}

/** A formatter for one unit, for a `Slider`'s `format`. */
export function sliderFormat(unit: RangeUnit | undefined, locale: string): (value: number) => string {
    return (value) => formatSliderValue(value, unit, locale);
}
