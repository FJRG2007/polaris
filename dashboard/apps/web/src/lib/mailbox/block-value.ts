/**
 * What a block is written as: a whole address or a whole domain, lowercase.
 *
 * Shared by the Blocked screen (as it is typed, and for each row of an
 * imported file) and the server (before anything is stored or searched), so
 * both read "  @Example.COM " the same way: the domain `example.com`.
 */

import { z } from "zod";

export type BlockKind = "address" | "domain";
export type BlockAction = "trash" | "junk";

export interface BlockValue {
    readonly value: string;
    readonly kind: BlockKind;
    /** The domain part of an address; the value itself for a domain. */
    readonly domain: string;
}

/** How long a value or a name may be: an address is at most 320 characters. */
export const BLOCK_VALUE_MAX = 320;
export const BLOCK_NAME_MAX = 120;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const LOCAL = /^[^\s@<>()[\]\\,;:"]{1,64}$/;

function isDomain(value: string): boolean {
    const labels = value.split(".");
    return labels.length >= 2 && labels.every((label) => LABEL.test(label)) && value.length <= 253;
}

/** Trimmed and lowercased, with the forms people paste taken off: a leading
 *  `@` on a domain, `mailto:`, and the angle brackets around an address. */
export function normalizeBlockInput(raw: string): string {
    return raw
        .trim()
        .toLowerCase()
        .replace(/^mailto:/, "")
        .replace(/^<(.*)>$/, "$1")
        .replace(/^@/, "")
        .trim();
}

/** The value a block is stored under, or null for something that is neither
 *  an address nor a domain. */
export function blockValueOf(raw: string): BlockValue | null {
    const value = normalizeBlockInput(raw);
    if (!value || value.length > BLOCK_VALUE_MAX) return null;
    const at = value.lastIndexOf("@");
    if (at === -1) return isDomain(value) ? { value, kind: "domain", domain: value } : null;
    const local = value.slice(0, at);
    const domain = value.slice(at + 1);
    if (!LOCAL.test(local) || !isDomain(domain)) return null;
    return { value, kind: "address", domain };
}

/** A name as it is searched: trimmed, single-spaced and lowercase. */
export function blockNameKey(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLowerCase().slice(0, BLOCK_NAME_MAX);
}

/** What a search box holds, ready to be compared with the stored columns. */
export function blockSearchKey(raw: string): string {
    return normalizeBlockInput(raw).replace(/\s+/g, " ").slice(0, BLOCK_VALUE_MAX);
}

/**
 * Every value a sender is blocked under: their address, their domain, and each
 * domain above it - so blocking `example.com` also catches `news.example.com`.
 * Stops short of the last label: nobody blocks `com`.
 */
export function blockCandidates(address: string): string[] {
    const parsed = blockValueOf(address);
    if (!parsed || parsed.kind !== "address") return [];
    const labels = parsed.domain.split(".");
    const domains: string[] = [];
    // At most eight levels: a real sender's domain is two to four deep.
    for (let start = 0; start < labels.length - 1 && domains.length < 8; start += 1)
        domains.push(labels.slice(start).join("."));
    return [parsed.value, ...domains];
}

/** One block as the screen sends it: an address or a domain, the name it was
 *  shown under, and where its mail goes. */
export const blockInputSchema = z
    .object({
        value: z.string().max(BLOCK_VALUE_MAX * 2),
        name: z.string().max(BLOCK_NAME_MAX * 2).optional().default(""),
        as: z.enum(["trash", "junk"]).optional().default("trash")
    })
    .transform((input, context) => {
        const parsed = blockValueOf(input.value);
        if (!parsed) {
            context.addIssue({ code: "custom", path: ["value"], message: "notBlockable" });
            return z.NEVER;
        }
        return {
            ...parsed,
            name: input.name.trim().replace(/\s+/g, " ").slice(0, BLOCK_NAME_MAX),
            as: input.as as BlockAction
        };
    });

export type BlockInput = z.output<typeof blockInputSchema>;
