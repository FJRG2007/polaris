/**
 * What can be handed to another owner, and the shapes the transfer code and its
 * screens share. Client-safe: no server imports.
 */

import { z } from "zod";

export const TRANSFER_KINDS = ["computer", "group", "project", "app", "space", "cloud"] as const;
export type TransferKind = (typeof TRANSFER_KINDS)[number];

export const transferKindSchema = z.enum(TRANSFER_KINDS);

/** How long an offer to another person stands, as on GitHub. */
export const OFFER_TTL_MS = 24 * 60 * 60 * 1000;

/** Where a thing goes: a person's own account, or an organization's shelf. */
export type TransferDestination =
    | { readonly type: "user"; readonly userId: string }
    | { readonly type: "org"; readonly orgId: string };

/** What the caller typed in the picker. `self` is the caller's own account. */
export const transferTargetSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("self") }),
    z.object({ type: z.literal("org"), orgId: z.string().uuid() }),
    z.object({ type: z.literal("person"), identifier: z.string().trim().min(1).max(254) }),
    // A person picked off the directory list, by id: the same offer as a typed
    // identifier, for somebody whose list entry has no username to type.
    z.object({ type: z.literal("user"), userId: z.string().uuid() })
]);
export type TransferTarget = z.infer<typeof transferTargetSchema>;

/** The most things one selection may move in a single transaction. */
export const MAX_BULK_TRANSFER = 100;
/** The most computers a group may hold and still move as one. */
export const MAX_GROUP_TRANSFER = 200;

/** A line of the confirmation: a noun key under `transfer.items` and how many. */
export interface TransferLine {
    readonly key: string;
    readonly count: number;
}

/** What a move carries along and what it leaves behind. */
export interface TransferImpact {
    readonly moves: readonly TransferLine[];
    readonly drops: readonly TransferLine[];
}

export const EMPTY_IMPACT: TransferImpact = { moves: [], drops: [] };

/** Keep only the lines that have something in them. */
export function lines(entries: readonly TransferLine[]): TransferLine[] {
    return entries.filter((entry) => entry.count > 0);
}
