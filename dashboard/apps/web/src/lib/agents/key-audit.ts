/**
 * The audit row for a write to an owner's provider keys.
 */

import { recordAudit, type AuditEvent } from "@/lib/audit-service";
import { isOrgOwner, type KeyOwner } from "@/lib/agents/key-owner";

/** One audit row for a write to these keys, by the person writing them. An
 *  organization's writes carry the organization, so its own history shows them. */
export async function auditKeyWrite(
    scope: { owner: KeyOwner; actorId: string },
    event: Omit<AuditEvent, "actorId" | "orgId">
): Promise<void> {
    await recordAudit({
        ...event,
        actorId: scope.actorId,
        ...(isOrgOwner(scope.owner) ? { orgId: scope.owner.orgId } : {})
    });
}
