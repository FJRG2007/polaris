/**
 * Asking for more once a limit is reached, and deciding it. An approval raises
 * the limit for the running period only. Server-only.
 */

import { companyDb } from "./db";
import { prisma } from "@polaris/db";
import { periodStart } from "./rules";
import { counterOwner, limitsFor } from "./limits";
import { notify } from "@/lib/notifications/dispatch";
import { orgPeopleHolding } from "@/lib/orgs/org-service";
import { wordsFor } from "@/lib/notifications/notice-words";

/** Most people told about one request. */
const APPROVERS_MOST = 50;
const ACCESS_HREF = "/polar/settings/access";

/** Who may approve: the organization's Polar managers, else the administrators. */
async function approversOf(orgId: string | null): Promise<string[]> {
    if (orgId) return (await orgPeopleHolding(orgId, "polar.manage")).slice(0, APPROVERS_MOST);
    const admins = await prisma.user.findMany({
        where: { isAdmin: true },
        select: { id: true },
        take: APPROVERS_MOST
    });
    return admins.map((row) => row.id);
}

async function tell(userId: string, key: "asked" | "approved" | "declined", who: string): Promise<void> {
    try {
        const t = await wordsFor(userId, "polar");
        await notify({
            userId,
            event: "agent.approval",
            title: t(`company.notices.${key}Title`),
            body: t(`company.notices.${key}Body`, { who }),
            href: key === "asked" ? ACCESS_HREF : "/polar",
            level: key === "declined" ? "warning" : "info",
            actionRequired: key === "asked"
        });
    } catch (error) {
        console.error("polar: could not tell about a limit request", error);
    }
}

/**
 * Ask for more on a limit that holds this person. One request per limit and
 * period: asking again changes nothing and tells nobody twice.
 */
export async function requestMore(userId: string, limitId: string, now: Date = new Date()): Promise<boolean> {
    const limit = (await limitsFor(userId)).find((entry) => entry.id === limitId);
    if (!limit) return false;
    const made = await companyDb().polarLimitRequest.createMany({
        data: [{ limitId, userId, orgId: limit.orgId, periodStart: periodStart(limit.period, now) }],
        skipDuplicates: true
    });
    if (made.count === 0) return true;
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, username: true } });
    await Promise.all(
        (await approversOf(limit.orgId)).map((approver) => tell(approver, "asked", person?.name || person?.username || ""))
    );
    return true;
}

export type Decision = { approve: true; amount: number } | { approve: false };

/**
 * Decide one pending request. `mayDecide` answers for the request's
 * organization (null: the deployment's). Only the first decision counts.
 */
export async function decideRequest(
    deciderId: string,
    requestId: string,
    decision: Decision,
    mayDecide: (orgId: string | null) => Promise<boolean>
): Promise<{ orgId: string | null; userId: string; limitId: string } | null> {
    const db = companyDb();
    const request = await db.polarLimitRequest.findUnique({ where: { id: requestId } });
    if (!request || request.status !== "pending" || !(await mayDecide(request.orgId))) return null;
    const limit = await db.polarSpendLimit.findUnique({ where: { id: request.limitId } });
    if (!limit) return null;
    const claimed = await db.polarLimitRequest.updateMany({
        where: { id: requestId, status: "pending" },
        data: {
            status: decision.approve ? "approved" : "declined",
            granted: decision.approve ? decision.amount : 0,
            decidedById: deciderId
        }
    });
    if (claimed.count === 0) return null;
    if (decision.approve) {
        const key = {
            limitId: limit.id,
            userId: counterOwner({ scopeType: limit.scopeType as "org" }, request.userId),
            periodStart: request.periodStart
        };
        await db.polarSpendCounter.createMany({ data: [key], skipDuplicates: true });
        await db.polarSpendCounter.updateMany({ where: key, data: { raised: { increment: decision.amount } } });
    }
    await tell(request.userId, decision.approve ? "approved" : "declined", "");
    return { orgId: request.orgId, userId: request.userId, limitId: limit.id };
}
