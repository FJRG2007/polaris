"use client";

import { CopyButton } from "../../index";

/** One value to type somewhere else, with its copy button. */
export function CopyLine({ value }: { value: string }) {
    return (
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
            <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre text-xs text-foreground">
                {value}
            </code>
            <CopyButton value={value} />
        </div>
    );
}
