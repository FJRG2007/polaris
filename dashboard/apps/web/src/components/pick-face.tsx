"use client";

/**
 * A row's face, which is also its checkbox. Shared by Mail and Analytics.
 *
 * A column of checkboxes down the left of every row is a column nobody reads
 * and everybody has to look past. The face is already there, the size of a
 * target, and it is the first thing a hand reaches for - so it is the box: a
 * pointer resting on it turns it into one, a click ticks it, and a ticked row
 * keeps the tick where the face was. With a keyboard it is a toggle button
 * that says which conversation it picks and whether it is picked.
 *
 * The turn is a short fade and shrink, and none at all for somebody who asked
 * for less motion.
 */

import { useState, type MouseEvent, type ReactNode } from "react";
import { cn } from "@polaris/ui";
import { Check } from "lucide-react";

const TURN = "motion-safe:transition-[opacity,transform] motion-safe:duration-150";

export function PickFace({
    face,
    picked,
    label,
    onToggle,
    unavailable,
    className
}: {
    /** The face drawn while the row is not being picked. */
    face: ReactNode;
    picked: boolean;
    /** What it picks, for a screen reader and the tooltip. */
    label: string;
    /** The click that ticked it, for which modifiers were down. */
    onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
    /** Why this row cannot be picked. The face stays a face, reads as disabled
     *  and says why on hover and to a screen reader, rather than a row with no
     *  box among rows that have one. */
    unavailable?: string;
    className?: string;
}) {
    // Hover is tracked rather than left to `:hover`, which a phone keeps on
    // whatever was last tapped: there the face would stay a box after a tap.
    const [hovered, setHovered] = useState(false);
    const box = !unavailable && (picked || hovered);
    return (
        <button
            type="button"
            aria-pressed={picked}
            aria-disabled={unavailable ? true : undefined}
            aria-label={unavailable ? `${label}. ${unavailable}` : label}
            title={unavailable ?? label}
            data-face={box ? "check" : "face"}
            className={cn(
                "group/face relative inline-flex shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                unavailable && "cursor-not-allowed opacity-60",
                className
            )}
            onPointerEnter={(event) => setHovered(event.pointerType === "mouse")}
            onPointerLeave={() => setHovered(false)}
            // Not a press on the row: the row opens the conversation, and a long
            // press on it picks - neither is what ticking the box means.
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                if (unavailable) return;
                onToggle(event);
            }}
        >
            <span
                aria-hidden
                // Flex, not block: a block puts the face in a line box, which
                // adds the font's descender under it, so the button came out
                // taller than wide and the tick drawn over it was an oval.
                className={cn(
                    "flex",
                    TURN,
                    box
                        ? "scale-75 opacity-0"
                        : !unavailable && "group-focus-visible/face:scale-75 group-focus-visible/face:opacity-0"
                )}
            >
                {face}
            </span>
            <span
                aria-hidden
                className={cn(
                    "absolute inset-0 flex items-center justify-center rounded-full",
                    TURN,
                    picked
                        ? "bg-primary text-primary-foreground"
                        : "border-2 border-border-strong bg-background",
                    box
                        ? "scale-100 opacity-100"
                        : cn("scale-75 opacity-0", !unavailable && "group-focus-visible/face:scale-100 group-focus-visible/face:opacity-100")
                )}
            >
                {picked ? <Check className="size-4 shrink-0" strokeWidth={3} /> : null}
            </span>
        </button>
    );
}
