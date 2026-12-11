/**
 * The "New project", "New environment", "New venue" entry of a picker: a + and
 * the words, after every real choice, opening what makes one instead of being
 * chosen. One look for it everywhere, so a reader finds it where they found it
 * in the last picker.
 *
 * `newOption` is the entry for a `Select`'s options, appended last; an
 * `AsyncSelect` takes the same `{ value, label }` as its `create` prop and draws
 * it last itself, below the list it pages in.
 */

import { Plus } from "lucide-react";
import type { SelectOption } from "./select";

/** The value and words of a picker's "New ..." entry. */
export interface NewOption {
    readonly value: string;
    readonly label: string;
}

/** The + in front of a picker's "New ..." entry. */
export function NewOptionIcon() {
    return <Plus aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

/** A `Select` option for the "New ..." entry - put it after every real option. */
export function newOption(value: string, label: string): SelectOption {
    return { value, label, icon: <NewOptionIcon /> };
}
