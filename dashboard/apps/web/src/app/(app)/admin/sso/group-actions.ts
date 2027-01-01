"use server";

/**
 * What an identity provider's groups give, as an administrator sets it. Every
 * action re-checks the administrator; the rules are parsed with the schema the
 * form validates against, and checked against what exists before they are stored.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { requireAdmin } from "@/lib/session";
import * as groups from "@/lib/sso-groups";
import { recordAudit } from "@/lib/audit-service";

const providerIdSchema = z.string().regex(core.SAML_PROVIDER_ID_PATTERN);

export async function ssoGroupsAction(providerId: string): Promise<groups.SsoGroupsView | null> {
    await requireAdmin();
    const id = providerIdSchema.safeParse(providerId);
    return id.success ? groups.ssoGroups(id.data).catch(() => null) : null;
}

export async function saveSsoGroupsAction(
    providerId: string,
    input: unknown
): Promise<{ ok: true } | { ok: false; at: number | null }> {
    const admin = await requireAdmin();
    const id = providerIdSchema.safeParse(providerId);
    const rules = core.ssoGroupRulesSchema.safeParse(input);
    if (!id.success) return { ok: false, at: null };
    if (!rules.success) {
        const at = rules.error.issues[0]?.path[0];
        return { ok: false, at: typeof at === "number" ? at : null };
    }
    try {
        await groups.saveSsoGroupRules(id.data, rules.data);
    } catch (error) {
        if (error instanceof groups.SsoRuleError) return { ok: false, at: error.index };
        console.error("[sso] saving the group rules failed", error);
        return { ok: false, at: null };
    }
    await recordAudit({
        actorId: admin.id,
        action: "instance.sso.updated",
        metadata: { providerId: id.data, groupRules: rules.data.length }
    });
    return { ok: true };
}

export async function searchSsoOrgsAction(input: {
    query: string;
    cursor: string | null;
}): Promise<Awaited<ReturnType<typeof groups.searchSsoOrgs>>> {
    await requireAdmin();
    const parsed = z
        .object({ query: z.string().trim().max(200), cursor: z.string().uuid().nullable() })
        .parse(input);
    return groups.searchSsoOrgs(parsed.query, parsed.cursor);
}

export async function ssoOrgOptionsAction(
    orgId: string
): Promise<Awaited<ReturnType<typeof groups.ssoOrgOptions>> | null> {
    await requireAdmin();
    const id = z.string().uuid().safeParse(orgId);
    return id.success ? groups.ssoOrgOptions(id.data).catch(() => null) : null;
}
