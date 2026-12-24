"use client";

/**
 * A Matter pairing code as it is typed: the 11-digit manual code every app
 * shows, one box a digit. The two other forms - 21 digits, and the `MT:` text
 * of the QR - do not fit those boxes, so a paste or a scan of one, or asking
 * for it, turns them into an ordinary field.
 */

import { useEffect, useState } from "react";
import { usePlacesT } from "./use-places-t";
import { CodeInput, Input } from "@polaris/ui";

const DIGITS = 11;

/** Whether a code is one the boxes cannot hold. */
function isLong(value: string): boolean {
    const bare = value.replace(/[\s-]/g, "");
    return !/^\d*$/.test(bare) || bare.length > DIGITS;
}

export function MatterCodeInput({
    value,
    onValueChange,
    disabled = false,
    invalid = false,
    label
}: {
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    invalid?: boolean;
    label: string;
}) {
    const t = usePlacesT();
    const [free, setFree] = useState(false);
    const long = isLong(value);
    const plain = free || long;
    // Kept an ordinary field once it held a long one: editing that down must
    // not swap the field under the typing.
    useEffect(() => {
        if (long) setFree(true);
    }, [long]);

    return (
        <div className="flex min-w-0 flex-col gap-1">
            {plain ? (
                <Input
                    value={value}
                    onChange={(event) => onValueChange(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={disabled}
                    aria-label={label}
                    aria-invalid={invalid || undefined}
                />
            ) : (
                <CodeInput
                    length={DIGITS}
                    value={value}
                    onValueChange={onValueChange}
                    disabled={disabled}
                    autoFocus={false}
                    autoComplete="off"
                    aria-label={label}
                    aria-invalid={invalid || undefined}
                    onPaste={(event) => {
                        const pasted = event.clipboardData.getData("text").trim();
                        if (!isLong(pasted)) return;
                        event.preventDefault();
                        onValueChange(pasted);
                    }}
                />
            )}
            {!disabled && !long && (
                <button
                    type="button"
                    className="self-start text-xs text-primary hover:underline"
                    onClick={() => setFree(!free)}
                >
                    {t(free ? "matterScan.shortCode" : "matterScan.longCode")}
                </button>
            )}
        </div>
    );
}
