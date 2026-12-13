"use server";

/**
 * The AI provider keys an organization owns, written from its Polar screen.
 *
 * The gate, and nothing else: every action takes the organization's id as its
 * first argument (bound by the page), checks it is one, and refuses unless the
 * signed-in person holds the organization's `polar.manage` - the same check the
 * screen is drawn from. The writes are the ones an account's and the
 * deployment's screens use, handed the organization's own rows, so a key
 * stored here is checked exactly as carefully and can never reach another
 * organization's list.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import { orgKeyOwner } from "@/lib/agents/key-owner";
import { mayManageOrgPolar } from "@/lib/polar/acting-org";
import type { AudiencePage } from "@/lib/agents/key-audience-read";
import type { ListPage } from "@/components/paged-list/use-paged-list";
import { answerProvidersPage, type ProviderTableRow } from "@/lib/polar/providers-table";
import * as transfer from "@/lib/agents/key-transfer-actions";
import * as keys from "@/lib/agents/model-key-actions";

/** Refused: not an organization this person may set Polar rules for. */
class OrgPolarRefused extends Error {
    constructor() {
        super("Not allowed to manage this organization's Polar keys.");
        this.name = "OrgPolarRefused";
    }
}

const orgIdSchema = z.string().uuid();

/** The organization's keys, written by somebody holding its `polar.manage`. */
async function orgScope(orgId: unknown): Promise<keys.KeyScope> {
    const parsed = orgIdSchema.safeParse(orgId);
    if (!parsed.success) throw new OrgPolarRefused();
    const user = await requireUser();
    const [allowed, org] = await Promise.all([
        mayManageOrgPolar(user, parsed.data),
        prisma.organization.findUnique({ where: { id: parsed.data }, select: { slug: true } })
    ]);
    if (!allowed || !org) throw new OrgPolarRefused();
    return {
        owner: orgKeyOwner(parsed.data),
        actorId: user.id,
        path: `/account/organizations/${org.slug}/polar`,
        audit: "org",
        sessionId: user.sessionId
    };
}

export async function addOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.addKey(await orgScope(orgId), input);
}

export async function updateOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.editKey(await orgScope(orgId), input);
}

export async function deleteOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.removeKey(await orgScope(orgId), input);
}

export async function deleteOrgModelKeysAction(
    orgId: unknown,
    input: unknown
): Promise<keys.BulkKeyResult> {
    return keys.removeKeys(await orgScope(orgId), input);
}

export async function reorderOrgModelKeysAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.reorderKeys(await orgScope(orgId), input);
}

export async function toggleOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.toggleKey(await orgScope(orgId), input);
}

export async function toggleOrgModelKeysAction(
    orgId: unknown,
    input: unknown
): Promise<keys.BulkKeyResult> {
    return keys.toggleKeys(await orgScope(orgId), input);
}

export async function limitOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.limitKey(await orgScope(orgId), input);
}

export async function reviveOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.reviveKey(await orgScope(orgId), input);
}

/** Who may spend one of the organization's keys. */
export async function audienceOrgModelKeyAction(
    orgId: unknown,
    input: unknown
): Promise<keys.KeyActionResult> {
    return keys.setKeyAudience(await orgScope(orgId), input);
}

/** The organization's teams and roles the "Available to" picker offers. */
export async function searchOrgKeyAudienceAction(
    orgId: unknown,
    input: unknown
): Promise<AudiencePage> {
    return keys.searchKeyAudience(await orgScope(orgId), input);
}

export async function previewOrgKeyImportAction(
    orgId: unknown,
    input: unknown
): Promise<transfer.ImportPreview> {
    return transfer.previewImport(await orgScope(orgId), input);
}

export async function importOrgKeysAction(
    orgId: unknown,
    input: unknown
): Promise<transfer.ImportResult> {
    return transfer.importKeys(await orgScope(orgId), input);
}

export async function exportOrgKeysAction(
    orgId: unknown,
    input: unknown
): Promise<transfer.ExportResult> {
    return transfer.exportKeys(await orgScope(orgId), input);
}

export async function setOrgKeyStrategyAction(
    orgId: unknown,
    input: unknown
): Promise<{ error?: string }> {
    return transfer.chooseStrategy(await orgScope(orgId), input);
}

/** One page of the organization's providers table. */
export async function orgProvidersPageAction(
    orgId: unknown,
    cursor: unknown,
    params: unknown,
    limit?: unknown
): Promise<ListPage<ProviderTableRow> | { error: string }> {
    return answerProvidersPage((await orgScope(orgId)).owner, cursor, params, limit);
}
