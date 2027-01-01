"use client";

/**
 * Hands Polar what is on screen: the text is quoted in its composer and the question
 * typed under it, for the reader to change or send. Nothing is drawn for an account
 * Polar is not for.
 */

import { Bot } from "lucide-react";
import { Button } from "@polaris/ui";
import { usePolarOptional } from "./polar-state";

export function AskPolarButton({
    label,
    quote,
    question,
    iconOnly = false,
    disabled = false,
    variant = "outline",
    className
}: {
    label: string;
    /** Read when it is pressed, so a log is quoted as it is by then. */
    quote: () => string;
    question: string;
    iconOnly?: boolean;
    disabled?: boolean;
    variant?: "outline" | "ghost" | "secondary";
    className?: string;
}) {
    const polar = usePolarOptional();
    if (!polar?.allowed) return null;
    return (
        <Button
            type="button"
            size={iconOnly ? "icon-sm" : "sm"}
            variant={variant}
            className={className}
            disabled={disabled}
            aria-label={iconOnly ? label : undefined}
            title={iconOnly ? label : undefined}
            onClick={() => polar.ask(quote(), question)}
        >
            <Bot className="size-4" aria-hidden />
            {!iconOnly && label}
        </Button>
    );
}
