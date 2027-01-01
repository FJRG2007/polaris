"use server";

/** Issuing the certificates that open a scope, and taking them away. */

import { z } from "zod";
import { recordAudit } from "@/lib/audit-service";
import { requirePermission } from "@/lib/session";
import { assertScopeOwner } from "@/lib/waf-service";
import * as certs from "@/lib/firewall/client-certs";
import { getTranslations } from "@/lib/i18n/request";
import { publishWafIntel } from "@/lib/waf-intel-service";
import {
    certScopeSchema,
    newCertSchema,
    type CertScope,
    type ClientCertRow,
    type IssuedCert,
    type NewCertInput
} from "@/lib/firewall/client-certs-schema";

/** Who is asking, once they are known to manage the scope. */
async function managerOf({ scopeType, scopeId }: CertScope): Promise<string> {
    const user = await requirePermission("deploy.manage");
    if (scopeType === "global") await requirePermission("system.manage");
    await assertScopeOwner(user.id, scopeType, scopeId);
    return user.id;
}

export async function getClientCertsAction(
    input: CertScope
): Promise<{ rows?: ClientCertRow[]; error?: string }> {
    const parsed = certScopeSchema.safeParse(input);
    const t = await getTranslations("firewall");
    if (!parsed.success) return { error: t("errors.load") };
    await managerOf(parsed.data);
    return { rows: await certs.listClientCerts(parsed.data) };
}

export async function issueClientCertAction(
    input: NewCertInput
): Promise<{ issued?: IssuedCert; error?: string }> {
    const parsed = newCertSchema.safeParse(input);
    const t = await getTranslations("firewall");
    if (!parsed.success) return { error: t("clientCerts.errors.create") };
    const { scopeType, scopeId, ...wanted } = parsed.data;
    const actorId = await managerOf({ scopeType, scopeId });
    let issued: Awaited<ReturnType<typeof certs.issueClientCert>>;
    try {
        issued = await certs.issueClientCert({ scopeType, scopeId }, wanted);
    } catch (caught) {
        // Its message can carry a path or a command, which are nobody's business here.
        console.error(
            "polaris: a client certificate was not issued:",
            caught instanceof Error ? caught.message : caught
        );
        return { error: t("clientCerts.errors.create") };
    }
    if ("refused" in issued) {
        return {
            error: t(
                issued.refused === "limit" ? "clientCerts.errors.limit" : "clientCerts.errors.request"
            )
        };
    }
    await recordAudit({
        actorId,
        action: "deploy.waf.cert.issue",
        targetType: "waf-scope",
        targetId: `${scopeType}:${scopeId}`
    });
    await publishWafIntel();
    return { issued };
}

export async function revokeClientCertAction(
    input: CertScope & { id: string }
): Promise<{ error?: string }> {
    const parsed = certScopeSchema.extend({ id: z.string().uuid() }).safeParse(input);
    const t = await getTranslations("firewall");
    if (!parsed.success) return { error: t("clientCerts.errors.revoke") };
    const { id, ...scope } = parsed.data;
    const actorId = await managerOf(scope);
    if (await certs.revokeClientCert(scope, id)) {
        await recordAudit({
            actorId,
            action: "deploy.waf.cert.revoke",
            targetType: "waf-client-cert",
            targetId: id
        });
        await publishWafIntel();
    }
    return {};
}
