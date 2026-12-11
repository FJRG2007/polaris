"use server";

/**
 * Polaris Cloud, from Admin > Domains > Remote access. Admin-gated: linking gives
 * the instance a public name and a certificate. A refusal comes back as a sentence
 * in the result rather than a throw, since Next hides a thrown message in
 * production.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as Cloud from "@/lib/polaris-cloud/service";
import { runScheduledJob } from "@/lib/cron/scheduler";

export interface CloudResult {
    readonly view: Cloud.CloudView | null;
    readonly error: string | null;
    /** The approval page to open, after a link was started. */
    readonly authorizeUrl?: string;
}

const startSchema = z.object({ origin: z.string().trim().url().max(500) }).strict();
const codeSchema = z.object({ code: z.string().max(40) }).strict();

async function settle(
    actorId: string,
    action: string | null,
    work: () => Promise<string | void>
): Promise<CloudResult> {
    const t = await getTranslations("admin");
    let authorizeUrl: string | void;
    try {
        authorizeUrl = await work();
    } catch (error) {
        if (error instanceof Cloud.CloudRefusal) {
            // Said in the reader's language, with who to ask, rather than the service's sentence.
            const message = error.code === "noAssignedName" ? t("domains.cloud.noAssignedName") : error.message;
            return { view: await Cloud.cloudView(), error: message };
        }
        console.error("polaris: Polaris Cloud:", error instanceof Error ? error.message : error);
        return { view: null, error: t("domains.cloud.failed") };
    }
    if (action) {
        await recordAudit({ actorId, action, targetType: "setting", targetId: "polaris-cloud" }).catch(() => undefined);
    }
    return { view: await Cloud.cloudView(), error: null, ...(authorizeUrl ? { authorizeUrl } : {}) };
}

/** Start a link. `origin` is the address the admin is on, which decides whether
 *  the approval comes back here by itself or as a code to paste. */
export async function startCloudLinkAction(input: unknown): Promise<CloudResult> {
    const actor = await requireAdmin();
    const parsed = startSchema.safeParse(input);
    if (!parsed.success) return { view: null, error: (await getTranslations("admin"))("domains.cloud.failed") };
    return settle(actor.id, null, async () => (await Cloud.startCloudLink(parsed.data.origin)).authorizeUrl);
}

/** Finish a link with the code the approval page showed. */
export async function completeCloudLinkAction(input: unknown): Promise<CloudResult> {
    const actor = await requireAdmin();
    const parsed = codeSchema.safeParse(input);
    if (!parsed.success) return { view: null, error: (await getTranslations("admin"))("domains.cloud.codeInvalid") };
    return settle(actor.id, "cloud.link", async () => {
        await Cloud.completeCloudLink(parsed.data.code);
        // The first heartbeat and the certificate order, now rather than on the next tick.
        void runScheduledJob("polaris-cloud").catch(() => undefined);
    });
}

export interface CloudPollResult extends CloudResult {
    /** What the poll found; `pending` carries the seconds to wait before the next one. */
    readonly poll: Cloud.CloudPoll | null;
}

/** Ask once whether the waiting link was approved, and finish it if so. The card
 *  calls this on a timer while a link waits, so approval needs nothing typed. */
export async function pollCloudLinkAction(): Promise<CloudPollResult> {
    const actor = await requireAdmin();
    const t = await getTranslations("admin");
    let poll: Cloud.CloudPoll;
    try {
        poll = await Cloud.pollCloudLink();
    } catch (error) {
        console.error("polaris: Polaris Cloud:", error instanceof Error ? error.message : error);
        return { view: null, error: t("domains.cloud.failed"), poll: null };
    }
    if (poll.state === "linked") {
        await recordAudit({ actorId: actor.id, action: "cloud.link", targetType: "setting", targetId: "polaris-cloud" }).catch(() => undefined);
        // The first heartbeat and the certificate order, now rather than on the next tick.
        void runScheduledJob("polaris-cloud").catch(() => undefined);
    }
    const error = poll.state !== "closed" ? null : poll.code === "noAssignedName" ? t("domains.cloud.noAssignedName") : poll.message;
    return { view: await Cloud.cloudView(), error, poll };
}

export async function cancelCloudLinkAction(): Promise<CloudResult> {
    const actor = await requireAdmin();
    return settle(actor.id, null, () => Cloud.cancelCloudLink());
}

export async function unlinkCloudAction(): Promise<CloudResult> {
    const actor = await requireAdmin();
    return settle(actor.id, "cloud.unlink", () => Cloud.unlinkCloud());
}

/** Check now: heartbeat, plan and game servers on a pass started right away. */
export async function refreshCloudAction(): Promise<CloudResult> {
    const actor = await requireAdmin();
    return settle(actor.id, null, async () => {
        await Cloud.requestCloudPass();
        // Not awaited: a pass can include a certificate order, which takes minutes.
        // The card follows it on its own refresh.
        void runScheduledJob("polaris-cloud").catch(() => undefined);
    });
}
