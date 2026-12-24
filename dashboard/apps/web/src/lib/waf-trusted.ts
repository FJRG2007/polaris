/**
 * The trusted-address list as an entry with a story, not only a string.
 *
 * Pure on purpose: the dialog validates against `trustedAddSchema` as the person types
 * and the server action parses the same schema again, so the two cannot disagree about
 * what an address, a note or a batch is. Nothing here reads a store.
 *
 * Storage stays two settings. The list is still the plain array of strings it always
 * was, because the jails, the detectors and the SSH sweep all read exactly that; the
 * note, the author and the date sit beside it in a map keyed by address. An install
 * that predates the map has none of it, and every entry then reads as "added before
 * this was recorded" rather than as broken.
 */

import { z } from "zod";
import { cidrOrIp, isCidr, isIpAddress, WAF_LIST_MAX } from "@polaris/core";

/** The longest note. A reminder of who or what the address is, not a document. */
export const TRUSTED_NOTE_MAX = 200;

/** Per-entry metadata, as stored. Every field is optional so an older write stays valid. */
export const trustedMetaSchema = z.object({
    note: z.string().max(TRUSTED_NOTE_MAX).optional(),
    by: z.string().max(200).optional(),
    byId: z.string().max(100).optional(),
    at: z.string().max(40).optional(),
    /** The last attempt to lift this address from the machines' own firewalls failed. */
    liftFailed: z.boolean().optional()
});
export type TrustedMeta = z.infer<typeof trustedMetaSchema>;

/** The stored map: address -> metadata. Anything that does not parse is dropped. */
export function parseTrustedMeta(raw: string | null | undefined): Record<string, TrustedMeta> {
    if (!raw) return {};
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return {};
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const out: Record<string, TrustedMeta> = {};
    for (const [address, meta] of Object.entries(value)) {
        const parsed = trustedMetaSchema.safeParse(meta);
        if (parsed.success) out[address] = parsed.data;
    }
    return out;
}

/** One row of the table, as it crosses to the browser. */
export interface TrustedEntry {
    readonly address: string;
    readonly note: string | null;
    readonly addedBy: string | null;
    /** ISO time, or null for an entry that predates the record. */
    readonly addedAt: string | null;
    readonly liftFailed: boolean;
}

/** Join the plain list with its metadata, in the list's own order. */
export function trustedEntries(
    list: readonly string[],
    meta: Record<string, TrustedMeta>
): TrustedEntry[] {
    return list.map((address) => {
        const row = meta[address];
        return {
            address,
            note: row?.note?.trim() ? row.note : null,
            addedBy: row?.by ?? null,
            addedAt: row?.at ?? null,
            liftFailed: row?.liftFailed === true
        };
    });
}

/** What is typed into the add dialog: one address or range, and an optional note. */
export const trustedAddSchema = z.object({
    address: cidrOrIp,
    note: z
        .string()
        .trim()
        .max(TRUSTED_NOTE_MAX)
        .optional()
        .transform((note) => (note ? note : undefined))
});
export type TrustedAdd = z.infer<typeof trustedAddSchema>;
/** What a caller sends, before the schema has trimmed it. */
export type TrustedAddInput = { address: string; note?: string };

/** A batch, as the server action receives it. */
export const trustedAddBatchSchema = z.array(trustedAddSchema).min(1).max(WAF_LIST_MAX);

/** A removal, as the server action receives it. */
export const trustedRemoveSchema = z.array(cidrOrIp).min(1).max(WAF_LIST_MAX);

/** Whether a string is an address or a range, for the field's live check. */
export function isTrustedAddress(value: string): boolean {
    const trimmed = value.trim();
    return isCidr(trimmed) || isIpAddress(trimmed);
}
