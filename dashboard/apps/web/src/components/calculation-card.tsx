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
import { CalculationCard as SharedCalculationCard } from "@polaris/ui/calculation-card";
import * as core from "@polaris/core";
import type { RowProps } from "@/components/search-rows";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Copy, CornerDownLeft, TextCursorInput } from "lucide-react";

type Translate = ReturnType<typeof useTranslations>;

/** What was typed, word by word, each marked as read past or understood. */
export const calculationWords = core.calculationWords;

export type CalculationCardView = core.CalculationCardView;

/** The card's words from the reader's catalog. */
function cardWords(t: Translate): core.CalculationCardWords {
    return {
        noRate: t("search.card.noRate"),
        rateMissing: (from, to) => t("search.calculationRateMissing", { from, to }),
        hexadecimal: t("search.card.hexadecimal"),
        binary: t("search.card.binary"),
        octal: t("search.card.octal"),
        base: (base) => t("search.card.base", { base }),
        fraction: t("search.card.fraction"),
        percentage: t("search.card.percentage"),
        rates: (currency, date) => t("search.card.rates", { currency, date }),
        answer: t("search.card.answer")
    };
}

/**
 * The pills of an answer, in the reader's language. `now` and `readerZone` are
 * the moment and the zone the question was asked in, which a time's left pill
 * is written in; `numberLocale` is the reader's region for the answer's
 * digits. The desktop launcher's own panel works out the same card.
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
    return core.calculationCardView(result, query, { locale, numberLocale, now, readerZone, words: cardWords(t) });
}

/** The card, as `@polaris/ui` draws it for every surface. */
export function CalculationCard({
    query,
    view,
    ...card
}: RowProps & { query: string; view: CalculationCardView; label: string; unavailable: boolean }) {
    return <SharedCalculationCard {...card} question={calculationWords(query)} answer={view.answer} questionPill={view.questionPill} answerPill={view.answerPill} />;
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
