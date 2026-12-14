"use client";

/**
 * The sender's face, which is also the row's checkbox.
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

import { useState, type MouseEvent } from "react";
import { cn } from "@polaris/ui";
import { Check } from "lucide-react";
import { SenderFace } from "./sender-face";

const TURN = "motion-safe:transition-[opacity,transform] motion-safe:duration-150";

export function PickFace({
    name,
    address,
    picked,
    label,
    onToggle,
    className
}: {
    name: string;
    address: string;
    picked: boolean;
    /** What it picks, for a screen reader and the tooltip. */
    label: string;
    /** The click that ticked it, for which modifiers were down. */
    onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
    className?: string;
}) {
    // Hover is tracked rather than left to `:hover`, which a phone keeps on
    // whatever was last tapped: there the face would stay a box after a tap.
    const [hovered, setHovered] = useState(false);
    const box = picked || hovered;
    return (
        <button
            type="button"
            aria-pressed={picked}
            aria-label={label}
            title={label}
            data-face={box ? "check" : "face"}
            className={cn(
                "group/face relative inline-flex size-7 shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                onToggle(event);
            }}
        >
            <span
                aria-hidden
                className={cn(
                    "block",
                    TURN,
                    box
                        ? "scale-75 opacity-0"
                        : "group-focus-visible/face:scale-75 group-focus-visible/face:opacity-0"
                )}
            >
                <SenderFace name={name} address={address} />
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
                        : "scale-75 opacity-0 group-focus-visible/face:scale-100 group-focus-visible/face:opacity-100"
                )}
            >
                {picked ? <Check className="size-4 shrink-0" strokeWidth={3} /> : null}
            </span>
        </button>
    );
}
