"use client";

/**
 * Hands Polar what is on screen: the text is quoted in its composer and the question
 * typed under it, for the reader to change or send - or sent at once, where the
 * question is already whole. A dialog it is pressed in closes, since the panel opens
 * on the page behind it, out of reach. Nothing is drawn for an account
 * Polar is not for.
 */

import { AppLogo, Button, useCloseDialog } from "@polaris/ui";
import { usePolarOptional } from "./polar-state";

export function AskPolarButton({
    label,
    quote,
    question,
    send = false,
    iconOnly = false,
    disabled = false,
    variant = "outline",
    className
}: {
    label: string;
    /** Read when it is pressed, so a log is quoted as it is by then. */
    quote: () => string;
    question: string;
    /** Ask it straight away rather than leave it typed. */
    send?: boolean;
    iconOnly?: boolean;
    disabled?: boolean;
    variant?: "outline" | "ghost" | "secondary";
    className?: string;
}) {
    const polar = usePolarOptional();
    const closeDialog = useCloseDialog();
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
            onClick={() => {
                polar.ask(quote(), question, send);
                closeDialog();
            }}
        >
            <AppLogo appId="polar" size={16} />
            {!iconOnly && label}
        </Button>
    );
}
