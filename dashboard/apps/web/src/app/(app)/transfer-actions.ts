"use server";

/**
 * What the transfer dialog and the incoming-offers list ask the server. Each
 * action validates its input, answers for the signed-in account, and reports a
 * refusal as `{ error }` in the reader's language instead of throwing. The
 * permission checks themselves live in `lib/transfer`, on both sides of a move.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import * as bulk from "@/lib/transfer/bulk";
import * as transfers from "@/lib/transfer/service";
import { getTranslations } from "@/lib/i18n/request";
import { transferNeedsProof, withTransferProof } from "@/lib/transfer/second-factor";
import { TransferError } from "@/lib/transfer/errors";
import { searchDirectory } from "@/lib/people/directory-search";
import { throttledMessage } from "@/lib/people/lookup-refusal";
import { directorySearchSchema, type DirectoryEntry } from "@polaris/core";
import {
    MAX_BULK_TRANSFER,
    transferKindSchema,
    transferTargetSchema,
    type TransferImpact,
    type TransferKind
} from "@/lib/transfer/kinds";

const target = z.object({
    kind: transferKindSchema,
    id: z.string().uuid(),
    target: transferTargetSchema,
    newName: z.string().trim().min(1).max(120).nullish()
});
const destinations = z.object({
    kind: transferKindSchema,
    id: z.string().uuid(),
    /** A selection: the destinations are those every one of them may go to. */
    ids: z.array(z.string().uuid()).min(1).max(MAX_BULK_TRANSFER).optional(),
    query: z.string().trim().max(100).default("")
});
const selection = z.object({
    kind: transferKindSchema,
    ids: z.array(z.string().uuid()).min(1).max(MAX_BULK_TRANSFER),
    target: transferTargetSchema
});
const offer = z.object({ id: z.string().uuid() });

/** `stepUp`: the move waits for a fresh second-factor proof (`useStepUpGate`);
 *  code `no-second-factor`: the account has none to give (`lib/transfer/second-factor`). */
export type TransferFailure = { error: string; code?: string; stepUp?: true };
type Failure = TransferFailure;

/** Where a moved thing is listed, so the screens it left and reached read fresh. */
const PATHS = [
    "/apps/deploy",
    "/tasks",
    "/remote-desktops",
    "/apps/installed",
    "/apps/servers",
    "/apps/games",
    "/account/organizations"
];

function refresh(): void {
    for (const path of PATHS) revalidatePath(path);
}

async function actor() {
    const user = await requireUser();
    return { id: user.id, isAdmin: user.isAdmin };
}

async function failure(caught: unknown): Promise<Failure> {
    const t = await getTranslations("ownership");
    if (caught instanceof TransferError)
        return {
            error: t(`errors.${caught.code}`, { value: caught.value ?? "" }),
            code: caught.code
        };
    const throttled = await throttledMessage(caught);
    if (throttled !== null) return { error: throttled, code: "throttled" };
    console.error(caught);
    return { error: t("errors.generic") };
}

/** Run `move`, behind this session's second-factor proof when it needs one. */
async function proved<T>(needsProof: boolean, move: () => Promise<T>) {
    if (!needsProof) return { done: await move() };
    return withTransferProof(await requireUser(), move);
}

async function invalid(): Promise<Failure> {
    return { error: (await getTranslations("ownership"))("errors.invalid") };
}

export async function transferDestinationsAction(
    raw: unknown
): Promise<Failure | { self: boolean; orgs: transfers.DestinationChoice[] }> {
    const parsed = destinations.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const id = parsed.data.ids
            ? await bulk.bulkLeader(who, parsed.data.kind, parsed.data.ids)
            : parsed.data.id;
        return await transfers.listDestinations(who, parsed.data.kind, id, parsed.data.query);
    } catch (caught) {
        return failure(caught);
    }
}

const directory = destinations.extend({ query: directorySearchSchema.shape.query });

/**
 * People and organizations the transfer picker offers for what was typed, in
 * one list: the organizations this can move to (the same check as
 * `listDestinations`) and, for a single thing, any person the caller may find.
 */
export async function transferDirectoryAction(
    raw: unknown
): Promise<Failure | { results: DirectoryEntry[] }> {
    const parsed = directory.safeParse(raw);
    if (!parsed.success) return { results: [] };
    try {
        const who = await actor();
        const id = parsed.data.ids
            ? await bulk.bulkLeader(who, parsed.data.kind, parsed.data.ids)
            : parsed.data.id;
        const allowed = await transfers.listDestinations(
            who,
            parsed.data.kind,
            id,
            parsed.data.query
        );
        const results = await searchDirectory(who, parsed.data.query, {
            scope: "transfer",
            // An offer stands for one thing, so a selection goes only to a shelf.
            people: !parsed.data.ids,
            orgIds: allowed.orgs.map((org) => org.id)
        });
        return { results };
    } catch (caught) {
        return failure(caught);
    }
}

export async function previewTransferAction(
    raw: unknown
): Promise<Failure | transfers.TransferPreview> {
    const parsed = target.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        return await transfers.previewTransfer(await actor(), parsed.data);
    } catch (caught) {
        return failure(caught);
    }
}

export async function transferAction(
    raw: unknown
): Promise<Failure | { status: "moved" | "offered"; to: string | null; impact: TransferImpact }> {
    const parsed = target.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const needsProof = await transferNeedsProof(
            who,
            parsed.data.kind,
            [parsed.data.id],
            parsed.data.target
        );
        const proven = await proved(needsProof, () => transfers.requestTransfer(who, parsed.data));
        if ("refused" in proven) return proven.refused;
        const done = proven.done;
        refresh();
        return {
            status: done.status,
            to: done.status === "offered" ? done.to : null,
            impact: done.impact
        };
    } catch (caught) {
        return failure(caught);
    }
}

export async function previewBulkTransferAction(
    raw: unknown
): Promise<Failure | transfers.TransferPreview> {
    const parsed = selection.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        return await bulk.previewBulk(await actor(), parsed.data);
    } catch (caught) {
        return failure(caught);
    }
}

export async function bulkTransferAction(
    raw: unknown
): Promise<Failure | { status: "moved"; to: null; impact: TransferImpact }> {
    const parsed = selection.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        const who = await actor();
        const needsProof = await transferNeedsProof(
            who,
            parsed.data.kind,
            parsed.data.ids,
            parsed.data.target
        );
        const proven = await proved(needsProof, () => bulk.requestBulk(who, parsed.data));
        if ("refused" in proven) return proven.refused;
        const done = proven.done;
        refresh();
        return { status: done.status, to: null, impact: done.impact };
    } catch (caught) {
        return failure(caught);
    }
}

export interface OfferView {
    readonly id: string;
    readonly kind: TransferKind;
    readonly name: string;
    readonly from: string;
    readonly expiresAt: string;
}

export async function listOffersAction(): Promise<OfferView[]> {
    const user = await requireUser();
    const offers = await transfers.listOffers(user.id);
    return offers.map((one) => ({ ...one, expiresAt: one.expiresAt.toISOString() }));
}

export async function acceptOfferAction(raw: unknown): Promise<Failure | { accepted: true }> {
    const parsed = offer.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        await transfers.acceptOffer(await actor(), parsed.data.id);
        refresh();
        return { accepted: true };
    } catch (caught) {
        return failure(caught);
    }
}

export async function declineOfferAction(raw: unknown): Promise<Failure | { declined: true }> {
    const parsed = offer.safeParse(raw);
    if (!parsed.success) return invalid();
    try {
        await transfers.declineOffer(await actor(), parsed.data.id);
        refresh();
        return { declined: true };
    } catch (caught) {
        return failure(caught);
    }
}
