"use client";

/**
 * The calculator's answer as Raycast draws it (manual.raycast.com/calculator:
 * "your expression displayed on the left, and the answer on the right"): one
 * wide card under a "Calculator" heading, split down the middle with an arrow,
 * what was typed large on the left and the answer large on the right, each with
 * a small pill under it that says exactly what it is - the moment and the zone
 * for a time, the unit or currency by name, the day the exchange rates are from.
 * The words the calculator only reads past ("in", "to", "here") are dimmed, so
 * the eye lands on what was understood.
 */

import { cn } from "@polaris/ui";
import * as core from "@polaris/core";
import type { RowProps } from "@/components/search-rows";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ArrowRight, Copy, CornerDownLeft, TextCursorInput } from "lucide-react";

type Translate = ReturnType<typeof useTranslations>;

/** Words the calculator reads past rather than as a value, English and Spanish. */
const CONNECTORS: ReadonlySet<string> = new Set([
    "in", "to", "as", "into", "of", "on", "off", "here", "is", "what", "the", "at", "from", "a", "an",
    "en", "de", "del", "el", "la", "los", "las", "aqui", "aquí", "es", "que", "qué"
]);

/** What was typed, word by word, each marked as read past or understood. */
export function calculationWords(query: string): { text: string; dim: boolean }[] {
    return query
        .split(/(\s+)/)
        .filter((part) => part.length > 0)
        .map((part) => ({ text: part, dim: CONNECTORS.has(part.toLowerCase()) }));
}

/** "2*3/4" written as it is read: "2 × 3 ÷ 4". */
function typeset(query: string): string {
    return query
        .replace(/\s*\*\s*/g, " × ")
        .replace(/\s*\/\s*/g, " ÷ ")
        .replace(/\s+/g, " ")
        .trim();
}

/** A unit's name, long and in the reader's language: "miles", "kilómetros". */
function unitName(unit: string, value: number, locale: string): string {
    const definition = core.unitById(unit);
    if (!definition?.intl) return unit;
    try {
        return new Intl.NumberFormat(locale, { style: "unit", unit: definition.intl, unitDisplay: "long" })
            .formatToParts(value)
            .filter((part) => part.type === "unit")
            .map((part) => part.value)
            .join("")
            .trim() || unit;
    } catch {
        return unit;
    }
}

/** A currency's name: "British pound", or the code itself when there is none. */
function currencyName(code: string, locale: string): string {
    try {
        return new Intl.DisplayNames(locale, { type: "currency" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/** An amount written out in full: "100.00 US dollars", "5 kilometers". */
function amountInWords(source: core.CalculationSource, locale: string): string {
    if (source.currency !== null) {
        try {
            return new Intl.NumberFormat(locale, { style: "currency", currency: source.currency, currencyDisplay: "name" }).format(source.value);
        } catch {
            return `${source.value} ${source.currency}`;
        }
    }
    if (source.unit) {
        const definition = core.unitById(source.unit);
        if (definition?.intl) {
            try {
                return new Intl.NumberFormat(locale, { style: "unit", unit: definition.intl, unitDisplay: "long" }).format(source.value);
            } catch {
                // An engine without the unit: the symbol below says the same.
            }
        }
        return `${source.value} ${source.unit}`;
    }
    return String(source.value);
}

/** A moment with its zone: "December 2, 12:00 PM GMT+1". */
function momentText(at: number, timeZone: string | undefined, locale: string, withTime: boolean): string {
    try {
        return new Intl.DateTimeFormat(locale, {
            timeZone,
            month: "long",
            day: "numeric",
            ...(withTime ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" } : { weekday: "long", year: "numeric" })
        }).format(at);
    } catch {
        return new Date(at).toISOString();
    }
}

/** "2026-11-27" as the reader writes a day. */
function dayText(day: string, locale: string): string {
    const at = Date.parse(`${day}T00:00:00Z`);
    if (!Number.isFinite(at)) return day;
    return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(at);
}

/** What the card shows: the big text and the pill on each side. */
export interface CalculationCardView {
    readonly answer: string;
    readonly questionPill: string;
    readonly answerPill: string;
}

/**
 * The pills of an answer. `now` and `readerZone` are the moment and the zone
 * the question was asked in, which a time's left pill is written in;
 * `numberLocale` is the reader's region for the answer's digits.
 */
export function calculationCardView(
    result: core.Calculation,
    query: string,
    {
        locale,
        numberLocale,
        now,
        readerZone,
        t
    }: { locale: string; numberLocale?: string; now: number; readerZone: string | undefined; t: Translate }
): CalculationCardView {
    if (result.unavailable) {
        return {
            answer: t("search.card.noRate"),
            questionPill: result.from ? currencyName(result.from, locale) : typeset(query),
            answerPill: t("search.calculationRateMissing", { from: result.from ?? "", to: result.currency ?? "" })
        };
    }
    const answer = core.formatCalculation(result, locale, numberLocale);
    if (result.time) {
        const { at, timeZone, show } = result.time;
        if (show === "date") {
            const days = Math.round((at - now) / 86_400_000);
            let relative: string;
            try {
                relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
            } catch {
                relative = String(days);
            }
            return { answer, questionPill: momentText(now, readerZone, locale, false), answerPill: relative };
        }
        return {
            answer,
            questionPill: momentText(at, readerZone, locale, true),
            answerPill: momentText(at, timeZone, locale, true)
        };
    }
    const questionPill = result.source ? amountInWords(result.source, locale) : typeset(query);
    if (result.base) {
        const name =
            result.base === 16 ? t("search.card.hexadecimal") : result.base === 2 ? t("search.card.binary") : result.base === 8 ? t("search.card.octal") : t("search.card.base", { base: result.base });
        return { answer, questionPill, answerPill: name };
    }
    if (result.fraction) return { answer, questionPill, answerPill: t("search.card.fraction") };
    if (result.unit === "%") return { answer, questionPill, answerPill: t("search.card.percentage") };
    if (result.unit) return { answer, questionPill, answerPill: unitName(result.unit, result.value, locale) };
    if (result.currency !== null) {
        const name = currencyName(result.currency, locale);
        return {
            answer,
            questionPill,
            answerPill: result.ratesDate ? t("search.card.rates", { currency: name, date: dayText(result.ratesDate, locale) }) : name
        };
    }
    return { answer, questionPill, answerPill: t("search.card.answer") };
}

/** A small rounded label under one side of the card. */
function Pill({ text }: { text: string }) {
    return (
        <span className="max-w-full truncate rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground" title={text}>
            {text}
        </span>
    );
}

/** The card itself: an option of the list, so the arrow keys land on it and Enter copies the answer. */
export function CalculationCard({
    query,
    view,
    label,
    unavailable,
    id,
    selected,
    onSelect,
    onHover
}: RowProps & { query: string; view: CalculationCardView; label: string; unavailable: boolean }) {
    return (
        <div
            id={id}
            role="option"
            aria-selected={selected}
            aria-label={label}
            data-active={selected}
            data-testid="search-calculation-card"
            onMouseMove={onHover}
            // Choosing the card copies; the field keeps focus to go on typing.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onSelect}
            className={cn(
                "relative grid cursor-pointer grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch rounded-md border transition-colors",
                selected ? "border-border bg-option-hover" : "border-transparent bg-muted/40 hover:bg-option-hover/60"
            )}
        >
            <div className="flex min-w-0 flex-col items-center justify-center gap-2 px-4 py-5 text-center">
                <span className="max-w-full truncate text-xl font-semibold tracking-tight" title={query}>
                    {calculationWords(query).map((word, at) => (
                        <span key={at} className={word.dim ? "text-foreground-subtle" : undefined}>
                            {word.text}
                        </span>
                    ))}
                </span>
                <Pill text={view.questionPill} />
            </div>
            <div className="flex flex-col items-center" aria-hidden="true">
                <span className="w-px flex-1 bg-border" />
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
                    <ArrowRight className="size-3.5" />
                </span>
                <span className="w-px flex-1 bg-border" />
            </div>
            <div className="flex min-w-0 flex-col items-center justify-center gap-2 px-4 py-5 text-center">
                <span
                    className={cn(
                        "max-w-full truncate font-semibold tabular-nums tracking-tight",
                        unavailable ? "text-base text-muted-foreground" : "text-xl"
                    )}
                    title={view.answer}
                >
                    {view.answer}
                </span>
                <Pill text={view.answerPill} />
            </div>
        </div>
    );
}

/** What the card's action panel (Ctrl+K) offers, Enter's copy first, as Raycast's does. */
export type CalculationAction = "copy" | "use" | "copyBoth";

export const CALCULATION_ACTIONS: readonly CalculationAction[] = ["copy", "use", "copyBoth"];

/** One entry of that panel. */
export function CalculationActionRow({
    action,
    id,
    selected,
    onSelect,
    onHover
}: RowProps & { action: CalculationAction }) {
    const t = useTranslations("components");
    const label = action === "copy" ? t("search.hintCalculation") : action === "use" ? t("search.card.use") : t("search.card.copyBoth");
    const Icon = action === "copy" ? CornerDownLeft : action === "use" ? TextCursorInput : Copy;
    return (
        <div
            id={id}
            role="option"
            aria-selected={selected}
            aria-label={label}
            data-active={selected}
            onMouseMove={onHover}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onSelect}
            className={cn(
                "flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-start text-sm transition-colors",
                selected ? "bg-option-hover" : "hover:bg-option-hover/60"
            )}
        >
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={label}>
                {label}
            </span>
        </div>
    );
}
