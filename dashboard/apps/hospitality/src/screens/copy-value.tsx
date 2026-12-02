"use client";

/**
 * Polaris' own copy button (icon only, the check mark once the clipboard has
 * it) at the size of a hospitality button, and at a finger's size in touch
 * mode. Every copy action in Hospitality is this one: never a button with the
 * word "Copy" on it (BUG-0191).
 */

import { TOUCH } from "./touch";
import { CopyButton, cn } from "@polaris/ui";

export function CopyValue(props: { value: string; label: string; className?: string }) {
    return (
        <CopyButton
            value={props.value}
            label={props.label}
            className={cn("grid size-8 shrink-0 place-items-center rounded-md hover:bg-muted", TOUCH, props.className)}
        />
    );
}
