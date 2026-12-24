"use client";

/**
 * A list of short values edited one row at a time: a box per value with its own
 * remove button and its own problem in words, and a button that adds a row.
 * For lists where each entry must be right on its own (resolver addresses, hosts)
 * and where a textarea of one per line would hide which one is wrong.
 *
 * A row not typed in yet is incomplete, not wrong: the parent decides, through
 * `issueOf`, what counts as a problem and returns null for an empty box.
 */

import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "@polaris/ui";

export function RowsEditor({
    values,
    onChange,
    issueOf,
    placeholder,
    addLabel,
    removeLabel,
    rowLabel,
    max,
    disabled = false,
    monospace = true
}: {
    values: readonly string[];
    onChange: (next: string[]) => void;
    /** What is wrong with the value at this row, in the reader's words, or null. */
    issueOf: (value: string, index: number) => string | null;
    placeholder?: string;
    addLabel: string;
    removeLabel: string;
    /** Names row `index` (1-based number given) for assistive technology. */
    rowLabel: (number: number) => string;
    max: number;
    disabled?: boolean;
    monospace?: boolean;
}) {
    const boxes = useRef<(HTMLInputElement | null)[]>([]);
    const [focusAt, setFocusAt] = useState<number | null>(null);
    useEffect(() => {
        if (focusAt === null) return;
        boxes.current[focusAt]?.focus();
        setFocusAt(null);
    }, [focusAt, values.length]);
    const full = values.length >= max;
    const add = () => {
        if (full || disabled) return;
        onChange([...values, ""]);
        setFocusAt(values.length);
    };
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {values.length > 0 ? (
                <ul className="flex min-w-0 flex-col gap-2">
                    {values.map((value, index) => {
                        const issue = issueOf(value, index);
                        return (
                            <li key={index} className="flex min-w-0 flex-col gap-1">
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        ref={(node) => {
                                            boxes.current[index] = node;
                                        }}
                                        className={monospace ? "font-mono" : undefined}
                                        value={value}
                                        placeholder={placeholder}
                                        disabled={disabled}
                                        spellCheck={false}
                                        autoComplete="off"
                                        aria-label={rowLabel(index + 1)}
                                        aria-invalid={issue !== null}
                                        onChange={(event) =>
                                            onChange(
                                                values.map((one, at) =>
                                                    at === index ? event.target.value : one
                                                )
                                            )
                                        }
                                        onKeyDown={(event) => {
                                            if (event.key !== "Enter") return;
                                            // Enter adds the next row instead of submitting the page's form.
                                            event.preventDefault();
                                            if (value.trim() !== "") add();
                                        }}
                                    />
                                    <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        disabled={disabled}
                                        aria-label={`${removeLabel}: ${value || rowLabel(index + 1)}`}
                                        title={removeLabel}
                                        onClick={() =>
                                            onChange(values.filter((_, at) => at !== index))
                                        }
                                    >
                                        <X className="size-4" aria-hidden />
                                    </Button>
                                </div>
                                {issue ? (
                                    <p role="alert" className="text-xs text-danger">
                                        {issue}
                                    </p>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || full}
                onClick={add}
            >
                <Plus className="size-4" aria-hidden />
                {addLabel}
            </Button>
        </div>
    );
}
