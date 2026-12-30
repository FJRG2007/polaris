/**
 * Which Deploy projects may send email through a mail server, and what their services
 * are handed to do it with.
 */

import { z } from "zod";
import { prepareEngine } from "./engine";
import { listDomains } from "../operations";
import type { Caller } from "./send";
import { readSenderKey, senderKey } from "./keys";
import { recordAudit } from "@/lib/audit-service";
import { prisma, type MailServer } from "@polaris/db";
import { requireProjectAccess } from "@/lib/deploy-project-access";
import { MailServerAccessError, type MailServerActor } from "../access";

export const senderSchema = z.object({
    serverId: z.string().uuid(),
    projectId: z.string().uuid(),
    domain: z.string().trim().toLowerCase().min(1).max(253),
    trackOpens: z.boolean().default(false),
    trackClicks: z.boolean().default(false)
});
export type SenderInput = z.output<typeof senderSchema>;

export interface SenderView {
    readonly id: string;
    readonly projectId: string;
    readonly project: string;
    readonly domain: string;
    readonly trackOpens: boolean;
    readonly trackClicks: boolean;
    readonly lastSentAt: string | null;
}

export async function listSenders(serverId: string): Promise<SenderView[]> {
    const rows = await prisma.mailAppSender.findMany({
        where: { serverId },
        include: { project: { select: { name: true } } },
        orderBy: { createdAt: "asc" }
    });
    return rows.map((row) => ({
        id: row.id,
        projectId: row.projectId,
        project: row.project.name,
        domain: row.domain,
        trackOpens: row.trackOpens,
        trackClicks: row.trackClicks,
        lastSentAt: row.lastSentAt?.toISOString() ?? null
    }));
}

/** Let a project send as a domain, or change how it does. */
export async function allowSender(actor: MailServerActor, server: MailServer, input: SenderInput): Promise<void> {
    await requireProjectAccess(input.projectId, actor.id, "project.settings").catch(() => {
        throw new MailServerAccessError("You cannot change that project.");
    });
    if (!(await listDomains(server)).some((domain) => domain.name === input.domain))
        throw new MailServerAccessError(`${input.domain} is not a domain of this mail server.`);
    const other = await prisma.mailAppSender.findUnique({ where: { projectId: input.projectId } });
    if (other && other.serverId !== server.id)
        throw new MailServerAccessError("That project already sends through another mail server. Remove it there first.");
    if (!server.appSecret) await prepareEngine(server);
    const data = { domain: input.domain, trackOpens: input.trackOpens, trackClicks: input.trackClicks };
    const row = await prisma.mailAppSender.upsert({
        where: { projectId: input.projectId },
        create: { serverId: server.id, projectId: input.projectId, ...data },
        update: data
    });
    await recordAudit({
        actorId: actor.id,
        action: "mailserver.app.allow",
        targetType: "mail-server",
        targetId: server.id,
        orgId: server.orgId ?? undefined,
        metadata: { projectId: row.projectId, domain: row.domain }
    });
}

export async function removeSender(actor: MailServerActor, server: MailServer, senderId: string): Promise<void> {
    const { count } = await prisma.mailAppSender.deleteMany({ where: { id: senderId, serverId: server.id } });
    if (!count) return;
    await recordAudit({
        actorId: actor.id,
        action: "mailserver.app.remove",
        targetType: "mail-server",
        targetId: server.id,
        orgId: server.orgId ?? undefined
    });
}

/** Who a project's key belongs to, or null when it is not one or was taken back. */
export async function callerWithKey(key: string): Promise<Caller | null> {
    const id = readSenderKey(key);
    if (!id) return null;
    const row = await prisma.mailAppSender.findUnique({ where: { id }, include: { server: true } });
    if (!row) return null;
    const { server, ...sender } = row;
    return { kind: "project", sender, server };
}

/** What a project's services are handed at each deploy, when it may send. */
export async function emailEnv(projectId: string, baseUrl: string): Promise<Record<string, string>> {
    const sender = await prisma.mailAppSender.findUnique({
        where: { projectId },
        select: { id: true, domain: true }
    });
    if (!sender) return {};
    return {
        POLARIS_EMAIL_URL: `${baseUrl.replace(/\/$/, "")}/api/v1/email`,
        POLARIS_EMAIL_KEY: senderKey(sender.id),
        POLARIS_EMAIL_FROM: `no-reply@${sender.domain}`
    };
}
