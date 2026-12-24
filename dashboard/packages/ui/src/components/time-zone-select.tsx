"use client";

/**
 * The one field Polaris asks for a time zone with: a searchable, virtualized
 * list of every IANA zone the browser knows, each row with its country's flag,
 * its city, its IANA name and its UTC offset right now.
 *
 * It reports the IANA name (`Europe/Madrid`), so a form keeps the string it
 * always stored. An empty value is the zone the browser is in: it is shown as
 * such and reported once, so a new record starts on the reader's own zone.
 *
 * Typing finds a zone by its name, its city, its country in English or in the
 * reader's language, or its offset, accents ignored ("espana", "spain",
 * "madrid", "+2"). The list is `AsyncSelect` over the zones held here: paged,
 * virtualized, portalled above dialogs and walked with the arrow keys.
 */

import { CountryFlag } from "./country-flag";
import { AsyncSelect } from "./async-select";
import { useLocale, useTranslations } from "../i18n";
import { useCallback, useEffect, useMemo } from "react";
import {
    detectTimeZone,
    formatUtcOffset,
    isTimeZone,
    searchTimeZones,
    timeZoneEntries,
    timeZoneOffsetMinutes,
    type TimeZoneEntry
} from "@polaris/core";

/** Rows asked for at a time; the list reads a further page near its end. */
const PAGE_SIZE = 40;

export interface TimeZoneSelectProps {
    /** An IANA zone, or "" for the zone the browser is in. */
    value: string;
    onValueChange: (zone: string) => void;
    disabled?: boolean;
    className?: string;
    contentClassName?: string;
    id?: string;
    "aria-label"?: string;
}

let cached: { locale: string; hour: number; entries: TimeZoneEntry[] } | null = null;

/** Every zone as a row, the browser's own first and UTC second; kept for the hour. */
function allEntries(locale: string): TimeZoneEntry[] {
    const hour = Math.floor(Date.now() / 3_600_000);
    if (cached && cached.locale === locale && cached.hour === hour) return cached.entries;
    const here = detectTimeZone();
    const rows = timeZoneEntries(locale);
    const first = [here, "UTC"];
    const entries = [
        ...first.flatMap((zone) => rows.filter((row) => row.id === zone)),
        ...rows.filter((row) => !first.includes(row.id))
    ];
    cached = { locale, hour, entries };
    return entries;
}

/** The row of one zone the list does not hold (an older alias), or null for a name nobody knows. */
function lookup(zone: string, locale: string): TimeZoneEntry | null {
    return allEntries(locale).find((row) => row.id === zone) ?? timeZoneEntries(locale, [zone])[0] ?? null;
}

/** `Europe/Madrid (UTC+01:00)`, as the trigger names a chosen zone. */
function chosenLabel(zone: string, locale: string): string {
    if (!isTimeZone(zone)) return zone;
    const offset = lookup(zone, locale)?.offset ?? formatUtcOffset(timeZoneOffsetMinutes(zone));
    return `${zone.replace(/_/g, " ")} (${offset})`;
}

export function TimeZoneSelect({
    value,
    onValueChange,
    disabled,
    className,
    contentClassName,
    id,
    "aria-label": ariaLabel
}: TimeZoneSelectProps) {
    const t = useTranslations("components");
    const locale = useLocale();
    const detected = useMemo(() => detectTimeZone(), []);
    const zone = value.trim() === "" ? detected : value;

    // An empty value is the browser's zone; say so to the form once, so what
    // it submits is what the field shows.
    useEffect(() => {
        if (value.trim() === "" && !disabled) onValueChange(detected);
        // The form's handler changes every render; only the value matters here.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value, disabled, detected]);

    const load = useCallback(
        async ({ query, cursor }: { query: string; cursor: string | null }) => {
            const found = searchTimeZones(allEntries(locale), query);
            const from = cursor === null ? 0 : Number(cursor);
            const items = found.slice(from, from + PAGE_SIZE);
            return { items, next: from + PAGE_SIZE < found.length ? String(from + PAGE_SIZE) : null };
        },
        [locale]
    );
    const chosen = useMemo(() => lookup(zone, locale), [zone, locale]);

    return (
        <AsyncSelect<TimeZoneEntry>
            id={id}
            value={zone}
            onValueChange={onValueChange}
            load={load}
            cacheKey={`time-zones:${locale}`}
            itemValue={(row) => row.id}
            itemLabel={(row) => row.id.replace(/_/g, " ")}
            itemDetail={(row) => [row.countryName, row.offset].filter(Boolean).join(" - ")}
            itemIcon={(row) => <CountryFlag code={row.country} />}
            selectedLabel={chosenLabel(zone, locale)}
            selectedIcon={chosen ? <CountryFlag code={chosen.country} /> : undefined}
            searchPlaceholder={t("timeZoneSelect.search")}
            emptyText={t("timeZoneSelect.empty")}
            aria-label={ariaLabel ?? t("timeZoneSelect.label")}
            disabled={disabled}
            className={className}
            contentClassName={contentClassName}
        />
    );
}
