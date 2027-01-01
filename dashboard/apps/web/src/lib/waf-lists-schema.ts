/**
 * What a saved address list may hold, shared by the form and the server.
 *
 * Entries are written one per line, or separated by commas or spaces as a file exported
 * from somewhere else has them. Everything after a `#` is a note to the reader.
 */

import { z } from "zod";
import { isCidr, isIpAddress } from "@polaris/core";

export const WAF_LIST_NAME_MAX = 60;
/** What one list may hold. The edge answers from it in memory at any size below this. */
export const WAF_LIST_ENTRIES_MAX = 50_000;

export interface ParsedEntries {
    readonly entries: string[];
    /** What is not an address or a range, as written. */
    readonly invalid: string[];
}

export function parseListEntries(text: string): ParsedEntries {
    const entries = new Set<string>();
    const invalid = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
        for (const word of line.replace(/#.*$/, "").split(/[\s,;]+/)) {
            if (word === "") continue;
            if (isCidr(word) || isIpAddress(word)) entries.add(word.toLowerCase());
            else invalid.add(word);
        }
    }
    return { entries: [...entries], invalid: [...invalid] };
}

const entry = z
    .string()
    .trim()
    .toLowerCase()
    .max(64)
    .refine((value) => isCidr(value) || isIpAddress(value));

export const wafListSchema = z.object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(WAF_LIST_NAME_MAX),
    entries: z.array(entry).min(1).max(WAF_LIST_ENTRIES_MAX)
});

export type WafListInput = z.infer<typeof wafListSchema>;

export interface WafListSummary {
    readonly id: string;
    readonly name: string;
    readonly count: number;
    /** How many saved scopes have a rule that points at it. */
    readonly usedBy: number;
    readonly updatedAt: string;
}
