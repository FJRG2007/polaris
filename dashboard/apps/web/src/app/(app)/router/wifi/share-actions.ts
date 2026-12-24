"use server";

/**
 * Showing a Wi-Fi network's password and sharing it. An administrator's alone,
 * like the rest of the Router app, and each of these also needs this session to
 * have proved itself a moment ago (`router-wifi`): a signed-in screen left open
 * is not enough to read a password out of the router. Every one is audited with
 * the network's id and never the password.
 *
 * Nothing here changes a network or its Wi-Fi.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { sharingBaseUrl } from "@/lib/domain-service";
import { stepUpRefusal, type StepUpRefusal } from "@/lib/step-up-gate";
import { wifiCredentials } from "@/lib/router/equipment/network-service";
import { ChatAccessError } from "@/lib/chat/access";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";
import { openDirect } from "@/lib/chat/chat-service";
import { sendWifiCard } from "@/lib/chat/wifi-card-post";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { WIFI_LINK_TTLS } from "@/lib/router/wifi-share-options";
import {
    createLink,
    listLinks,
    revokeLink,
    WifiShareRefusal,
    type WifiLinkSummary,
    type WifiShareCredentials
} from "@/lib/router/wifi-share";

type Failure = { error: string; stepUp?: undefined } | StepUpRefusal;
type Result<T = object> = Failure | ({ error?: undefined; stepUp?: undefined } & T);

const networkSchema = z.object({
    routerId: z.string().uuid(),
    networkId: z.string().regex(/^[a-z0-9]{1,12}$/)
});

const createSchema = networkSchema.extend({
    ttl: z.enum(Object.keys(WIFI_LINK_TTLS) as [keyof typeof WIFI_LINK_TTLS]),
    oneTime: z.boolean()
});

const sendSchema = networkSchema.extend({ recipientId: z.string().min(1).max(64) });

const revokeSchema = networkSchema.extend({ id: z.string().regex(/^[0-9a-f]{16}$/) });

async function failure(
    code: "invalid" | "missing" | "tooMany" | "generic" | "self"
): Promise<Failure> {
    const t = await getTranslations("router");
    return { error: t(`wifiShare.errors.${code}`) };
}

async function failed(error: unknown): Promise<Failure> {
    if (error instanceof z.ZodError) return failure("invalid");
    if (error instanceof WifiShareRefusal) return failure(error.code);
    console.error("polaris: a Wi-Fi sharing action failed:", error);
    return failure("generic");
}

/** The network's name and password, for this screen to show and draw the QR from. */
export async function revealWifiAction(
    input: unknown
): Promise<Result<{ credentials: WifiShareCredentials }>> {
    const user = await requireAdmin();
    try {
        const parsed = networkSchema.parse(input);
        const unproved = await stepUpRefusal(user, "router-wifi");
        if (unproved) return unproved;
        const credentials = await wifiCredentials(parsed.routerId, parsed.networkId);
        if (!credentials) return failure("missing");
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wifi.reveal",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { networkId: parsed.networkId }
        });
        return { credentials };
    } catch (error) {
        return failed(error);
    }
}

/**
 * The first step of sending a network to somebody in Polaris: the conversation
 * with them (opened here) and the network as it is now, for this browser to seal
 * into the card when that conversation is end-to-end encrypted. The server never
 * writes a sealed card: it would hold the password in clear. Where the
 * conversation is not sealed, `sendWifiAction` posts the card instead.
 * Needs the same proof and permission as showing the password.
 */
export async function prepareWifiSendAction(
    input: unknown
): Promise<
    Result<{
        channelId: string;
        credentials: WifiShareCredentials;
        /** The signed-in account and where sealed chat stands, for this page to seal as Chat does. */
        userId: string;
        e2ee: ChatE2eeState;
    }>
> {
    const user = await requireAdmin();
    try {
        const parsed = sendSchema.parse(input);
        if (parsed.recipientId === user.id) return failure("self");
        const unproved = await stepUpRefusal(user, "router-wifi");
        if (unproved) return unproved;
        const credentials = await wifiCredentials(parsed.routerId, parsed.networkId);
        if (!credentials) return failure("missing");
        let channelId: string;
        try {
            channelId = await openDirect({ id: user.id }, [parsed.recipientId]);
        } catch (error) {
            if (!(error instanceof ChatAccessError)) throw error;
            return { error: error.textIn(await getUserLocale(user.id)) };
        }
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wifi.send.prepare",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { networkId: parsed.networkId, recipientId: parsed.recipientId }
        });
        return { channelId, credentials, userId: user.id, e2ee: await chatE2eeState() };
    } catch (error) {
        return failed(error);
    }
}

/**
 * The network, as it is now, sent to somebody in Polaris as a chat card. The
 * card keeps what it was sent with; the audit names the network and the
 * recipient, never the password.
 */
export async function sendWifiAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const parsed = sendSchema.parse(input);
        if (parsed.recipientId === user.id) return failure("self");
        const unproved = await stepUpRefusal(user, "router-wifi");
        if (unproved) return unproved;
        const credentials = await wifiCredentials(parsed.routerId, parsed.networkId);
        if (!credentials) return failure("missing");
        try {
            await sendWifiCard({
                senderId: user.id,
                recipientId: parsed.recipientId,
                credentials
            });
        } catch (error) {
            if (!(error instanceof ChatAccessError)) throw error;
            // Why the person cannot be messaged, in the sender's own language.
            return { error: error.textIn(await getUserLocale(user.id)) };
        }
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wifi.send",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { networkId: parsed.networkId, recipientId: parsed.recipientId }
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function listWifiLinksAction(
    input: unknown
): Promise<Result<{ links: WifiLinkSummary[] }>> {
    await requireAdmin();
    try {
        const parsed = networkSchema.parse(input);
        return { links: await listLinks(parsed.routerId, parsed.networkId) };
    } catch (error) {
        return failed(error);
    }
}

/** A public link to the network. The address is shown once, here: only a hash is kept. */
export async function createWifiLinkAction(
    input: unknown
): Promise<Result<{ url: string; link: WifiLinkSummary }>> {
    const user = await requireAdmin();
    try {
        const parsed = createSchema.parse(input);
        const unproved = await stepUpRefusal(user, "router-wifi");
        if (unproved) return unproved;
        const made = await createLink({ ...parsed, actorId: user.id });
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wifi.share.create",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { networkId: parsed.networkId, ttl: parsed.ttl, oneTime: parsed.oneTime }
        });
        return {
            url: `${await sharingBaseUrl()}/w/${made.token}`,
            link: {
                id: made.id,
                createdAt: Date.now(),
                expiresAt: made.expiresAt,
                oneTime: parsed.oneTime
            }
        };
    } catch (error) {
        return failed(error);
    }
}

export async function revokeWifiLinkAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const parsed = revokeSchema.parse(input);
        if (!(await revokeLink(parsed.routerId, parsed.networkId, parsed.id)))
            return failure("missing");
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wifi.share.revoke",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { networkId: parsed.networkId }
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}
