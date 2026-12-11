/**
 * The calculator's answer as Raycast draws it (manual.raycast.com/calculator:
 * "your expression displayed on the left, and the answer on the right"): one
 * wide card split down the middle with an arrow, what was typed large on the
 * left and the answer large on the right, each with a small pill under it that
 * says exactly what it is. The words the calculator only reads past ("in",
 * "to", "here") are dimmed, so the eye lands on what was understood.
 *
 * Drawn the same by the dashboard's palette and the desktop launcher's own
 * panel; each works out the pills (`@polaris/core` `calculationCardView`) in
 * its own language and hands them in.
 */

import { cn } from "../lib/cn";
import { ArrowRight } from "lucide-react";

export interface CalculationCardProps {
    readonly id: string;
    readonly selected: boolean;
    readonly onSelect: () => void;
    readonly onHover: () => void;
    /** What was typed, as `calculationWords` splits it. */
    readonly question: readonly { readonly text: string; readonly dim: boolean }[];
    readonly answer: string;
    readonly questionPill: string;
    readonly answerPill: string;
    /** What the card is read as: "12*3 = 36. Enter copies it." */
    readonly label: string;
    /** The answer is waiting on a rate: drawn smaller and muted. */
    readonly unavailable: boolean;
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
export function CalculationCard({ id, selected, onSelect, onHover, question, answer, questionPill, answerPill, label, unavailable }: CalculationCardProps) {
    const typed = question.map((word) => word.text).join("");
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
                <span className="max-w-full truncate text-xl font-semibold tracking-tight" title={typed}>
                    {question.map((word, at) => (
                        <span key={at} className={word.dim ? "text-foreground-subtle" : undefined}>
                            {word.text}
                        </span>
                    ))}
                </span>
                <Pill text={questionPill} />
            </div>
            <div className="flex flex-col items-center" aria-hidden="true">
                <span className="w-px flex-1 bg-border" />
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
                    <ArrowRight className="size-3.5 rtl:rotate-180" />
                </span>
                <span className="w-px flex-1 bg-border" />
            </div>
            <div className="flex min-w-0 flex-col items-center justify-center gap-2 px-4 py-5 text-center">
                <span
                    className={cn("max-w-full truncate font-semibold tabular-nums tracking-tight", unavailable ? "text-base text-muted-foreground" : "text-xl")}
                    title={answer}
                >
                    {answer}
                </span>
                <Pill text={answerPill} />
            </div>
        </div>
    );
}
