"use client";

/**
 * The small composer a screen hands Polar a request from: the field, and the
 * send button inside it. Enter sends and Shift+Enter starts a new line, as in
 * the chat itself. It sits in the caller's form, which does the sending.
 */

import { ArrowUp } from "lucide-react";
import { Button, Textarea } from "@polaris/ui";

export function PolarPrompt({
    id,
    rows = 1,
    value,
    label,
    sendLabel,
    onChange,
    maxLength,
    placeholder,
    sending = false,
    disabled = false,
    autoFocus = false
}: {
    id?: string;
    rows?: number;
    value: string;
    label: string;
    /** What the send button is called, in the words of the screen it is on. */
    sendLabel: string;
    onChange: (value: string) => void;
    maxLength?: number;
    placeholder?: string;
    sending?: boolean;
    disabled?: boolean;
    autoFocus?: boolean;
}) {
    const ready = value.trim().length > 0 && !sending && !disabled;
    return (
        <div className="flex min-w-0 items-end gap-1 rounded-lg border border-border bg-background p-1 focus-within:border-ring">
            <Textarea
                id={id}
                rows={rows}
                value={value}
                aria-label={label}
                autoFocus={autoFocus}
                maxLength={maxLength}
                placeholder={placeholder}
                className="max-h-40 min-h-8 min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-1.5 [field-sizing:content] focus-visible:outline-none focus-visible:ring-0"
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                        return;
                    event.preventDefault();
                    if (ready) event.currentTarget.form?.requestSubmit();
                }}
            />
            <Button
                type="submit"
                size="icon"
                className="size-8 shrink-0"
                title={sendLabel}
                aria-label={sendLabel}
                aria-busy={sending}
                disabled={!ready}
            >
                <ArrowUp aria-hidden="true" />
            </Button>
        </div>
    );
}
