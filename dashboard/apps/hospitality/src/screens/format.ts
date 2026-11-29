"use client";

/** Hospitality's formatters, bound to the reader's Polaris display preferences. */

import { useMemo } from "react";
import { hostUi } from "@polaris/app-host/client";
import { formatMoney, formatRate, typedAmount } from "../model/money-format";
import { detectCountry } from "../model/tax-presets";

export function useHospitalityFormat() {
    const format = hostUi.displayFormat.useDisplayFormat();
    return useMemo(
        () => ({
            ...format,
            money: (cents: number, currency: string) => formatMoney(format, cents, currency),
            rate: (basisPoints: number) => formatRate(format, basisPoints),
            typed: (cents: number) => typedAmount(format, cents)
        }),
        [format]
    );
}

/** The country this device suggests: the Polaris time zone preference, else the browser's, else the language. */
export function useDetectedCountry(): string {
    const format = useHospitalityFormat();
    const preferred = format.preferences.timeZone;
    const zone = preferred && preferred !== "auto" ? preferred : Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locales = typeof navigator === "undefined" ? [] : [...(navigator.languages ?? []), navigator.language];
    return detectCountry({ timeZone: zone, locales });
}
