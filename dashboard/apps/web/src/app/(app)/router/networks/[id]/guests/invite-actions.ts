"use server";

/**
 * Inviting people of this Polaris onto a guest network. An administrator's alone,
 * like the rest of the Router app, and an invitation carries the Wi-Fi password,
 * so it asks for the same proof as sharing it does.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireAdmin } from "@/lib/session";
import { findPeople } from "@/lib/people-search";
import { recordAudit } from "@/lib/audit-service";
import { ChatAccessError } from "@/lib/chat/access";
import { openDirect } from "@/lib/chat/chat-service";
import { getTranslations } from "@/lib/i18n/request";
import * as invites from "@/lib/router/portal/invites";
import { listFriendsPage } from "@/lib/friends-service";
import { sendWifiCard } from "@/lib/chat/wifi-card-post";
import { isSealedOnlyRefusal } from "@/lib/chat/messages";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { inviteNetwork } from "@/lib/router/portal/invite-network";
import type { WifiShareCredentials } from "@/lib/router/wifi-share";
import { inviteSchema } from "@/lib/router/portal/schema";
import { stepUpRefusal, type StepUpRefusal } from "@/lib/step-up-gate";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";

type Failure = { error: string; stepUp?: undefined } | StepUpRefusal;
type Result<T = object> = Failure | ({ error?: undefined; stepUp?: undefined } & T);

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("portal.invite.errors.invalid") };
    if (error instanceof invites.InviteRefusal) return { error: t(`portal.invite.errors.${error.code}`) };
    console.error("polaris: a guest invitation action failed:", error);
    return { error: t("errors.generic") };
}

export interface SentInvites {
    readonly count: number;
    /** Invited, but the card could not be delivered, and why. */
    readonly undelivered: { readonly name: string; readonly reason: string }[];
    /** Conversations only this browser can write to: end-to-end encrypted ones. */
    readonly toSeal: string[];
    /** What those cards hold; null when there is none to seal. */
    readonly seal: {
        readonly userId: string;
        readonly e2ee: ChatE2eeState;
        readonly credentials: WifiShareCredentials;
        readonly guest: { readonly startsAt: number; readonly endsAt: number | null };
    } | null;
}

export async function inviteGuestsAction(input: unknown): Promise<Result<SentInvites>> {
    const user = await requireAdmin();
    try {
        const parsed = inviteSchema.parse(input);
        const unproved = await stepUpRefusal(user, "router-wifi");
        if (unproved) return unproved;
        const network = await inviteNetwork(parsed.r, parsed.n);
        const t = await getTranslations("router");
        if (network.blocked !== null) return { error: t(`portal.invite.blocked.${network.blocked}`) };
        const made = await invites.createInvites(input, user.id);
        const guest = { startsAt: made.startsAt.getTime(), endsAt: made.endsAt?.getTime() ?? null };
        const undelivered: { name: string; reason: string }[] = [];
        const toSeal: string[] = [];
        for (const invitee of made.invitees) {
            await recordAudit({
                actorId: user.id,
                action: "router.portal.invited",
                targetType: "network-equipment",
                targetId: parsed.r,
                metadata: {
                    networkId: parsed.n,
                    userId: invitee.userId,
                    startsAt: made.startsAt.toISOString(),
                    endsAt: made.endsAt?.toISOString() ?? null
                }
            });
            try {
                await sendWifiCard({
                    senderId: user.id,
                    recipientId: invitee.userId,
                    credentials: network.credentials,
                    guest
                });
            } catch (error) {
                if (isSealedOnlyRefusal(error))
                    toSeal.push(await openDirect({ id: user.id }, [invitee.userId]));
                else if (error instanceof ChatAccessError)
                    undelivered.push({ name: invitee.name, reason: error.textIn(await getUserLocale(user.id)) });
                else {
                    console.error("polaris: a guest invitation card was not sent:", error);
                    undelivered.push({ name: invitee.name, reason: t("errors.generic") });
                }
            }
        }
        return {
            count: made.invitees.length,
            undelivered,
            toSeal,
            seal: toSeal.length
                ? { userId: user.id, e2ee: await chatE2eeState(), credentials: network.credentials, guest }
                : null
        };
    } catch (error) {
        return failed(error);
    }
}

export async function listInvitesAction(
    input: unknown
): Promise<{ items: invites.InviteView[]; next: string | null } | { error: string }> {
    await requireAdmin();
    try {
        return await invites.listInvitePage(input);
    } catch (error) {
        return failed(error);
    }
}

const idSchema = z.object({ id: z.string().uuid() });

export async function revokeInviteAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        const revoked = await invites.revokeInvite(id);
        await recordAudit({
            actorId: user.id,
            action: "router.portal.invite-revoked",
            targetType: "network-equipment",
            targetId: revoked.routerId,
            metadata: { userId: revoked.userId }
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export interface Choice {
    readonly id: string;
    readonly name: string;
    readonly detail: string;
}

const searchSchema = z.object({
    query: z.string().trim().max(100).default(""),
    cursor: z.string().max(400).nullable().default(null)
});

type Page = { items: Choice[]; next: string | null };

/** Anybody of this Polaris, by name or username. */
export async function searchInviteePeopleAction(input: unknown): Promise<Page> {
    const user = await requireAdmin();
    const { query } = searchSchema.parse(input);
    const found = await findPeople(user, query, { reachableOnly: false, limit: 20 });
    return {
        items: found.people.map((one) => ({
            id: one.id,
            name: one.name,
            detail: one.username ?? ""
        })),
        next: null
    };
}

/** The inviter's friends, a page at a time. */
export async function searchInviteeFriendsAction(input: unknown): Promise<Page> {
    const user = await requireAdmin();
    const { query, cursor } = searchSchema.parse(input);
    const after = cursor ? z.object({ name: z.string(), id: z.string().uuid() }).parse(JSON.parse(cursor)) : null;
    const page = await listFriendsPage(user.id, { query, after });
    return {
        items: page.items.map((one) => ({ id: one.id, name: one.name, detail: one.contact })),
        next: page.cursor ? JSON.stringify(page.cursor) : null
    };
}

/** The groups of this instance, a page at a time. */
export async function searchInviteeGroupsAction(input: unknown): Promise<Page> {
    await requireAdmin();
    const { query, cursor } = searchSchema.parse(input);
    const found = await prisma.group.findMany({
        where: {
            ...(query ? { name: { contains: query, mode: "insensitive" as const } } : {}),
            ...(cursor ? { AND: { name: { gt: cursor } } } : {})
        },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
        take: 21
    });
    const items = found.slice(0, 20);
    return {
        items: items.map((one) => ({ id: one.id, name: one.name, detail: "" })),
        next: found.length > 20 ? items[items.length - 1]!.name : null
    };
}

