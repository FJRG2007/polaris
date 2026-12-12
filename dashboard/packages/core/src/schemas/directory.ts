/**
 * Looking somebody up: a person or an organization, by part of a name, a handle,
 * or a whole email address.
 *
 * One normalizer for every field that names an account, read the same way in the
 * browser and on the server, so what the picker searched for and what the
 * server matched are the same text. One schema for what such a field sends.
 */

import { z } from "zod";

/** The fewest characters a lookup runs on: one letter is a page of the
 *  directory, not a search. */
export const DIRECTORY_SEARCH_MIN = 2;
/** The most entries one lookup answers with. */
export const DIRECTORY_SEARCH_LIMIT = 8;
/** The longest term a lookup reads: the longest email address there is. */
export const DIRECTORY_SEARCH_MAX = 254;

/** What kind of identifier a lookup term is. An email address only ever
 *  matches as a whole, so the shape decides which rule applies. */
export type LookupTermKind = "email" | "handle" | "text";

export interface LookupTerm {
    /** The term as the server reads it: trimmed, an address lowercased, a
     *  handle without its leading "@" and lowercased. */
    readonly value: string;
    readonly kind: LookupTermKind;
}

const EMAIL = z.string().email();

/**
 * The one way a typed identifier is read. Trims, lowercases an address, takes
 * the "@" off a handle. Never patches an invalid term into a valid one: a term
 * that is not an address stays text and is matched as text.
 */
export function normalizeLookupTerm(raw: string): LookupTerm {
    const value = raw.trim();
    if (value.includes("@", 1) && EMAIL.safeParse(value).success) {
        return { value: value.toLowerCase(), kind: "email" };
    }
    if (value.startsWith("@"))
        return { value: value.slice(1).trim().toLowerCase(), kind: "handle" };
    return { value, kind: "text" };
}

/** What a picker sends while somebody types. */
export const directorySearchSchema = z.object({
    query: z.string().trim().min(DIRECTORY_SEARCH_MIN).max(DIRECTORY_SEARCH_MAX)
});

/** One entry a picker offers: a person or an organization. */
export interface DirectoryEntry {
    readonly kind: "user" | "org";
    readonly id: string;
    readonly name: string;
    /** Username, or an organization's slug. Never an email address. */
    readonly handle: string | null;
    readonly image: string | null;
    /** Why it cannot be picked here, in words, when it cannot. Shown disabled. */
    readonly unavailable?: string;
}
