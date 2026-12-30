/**
 * A page's own Slack app: `/subscribe` in a channel follows the page there, and
 * updates are posted with the app's bot token. The signing secret and token are
 * sealed at rest and never read back to a screen.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { newToken } from "./subscriptions";
import { statusCatalogs } from "../../messages";
import { createHmac, timingSafeEqual } from "node:crypto";

export const SLACK_CHANNEL = "slackapp";
/** How old a signed request may be, as Slack's documentation asks. */
const MAX_AGE_SECONDS = 5 * 60;
const MAX_BODY = 8 * 1024;

/** A sealed secret as one stored string. */
export async function seal(value: string): Promise<string> {
    const sealed = await host.appSecrets.seal(value);
    return JSON.stringify({
        c: Buffer.from(sealed.encryptedSecret).toString("base64"),
        n: Buffer.from(sealed.secretNonce).toString("base64"),
        k: sealed.secretKeyId
    });
}

/** Null when the stored secret can no longer be read, which counts as not set up. */
async function open(stored: string): Promise<string | null> {
    const value = JSON.parse(stored) as { c: string; n: string; k: string };
    return host.appSecrets.open({
        encryptedSecret: new Uint8Array(Buffer.from(value.c, "base64")),
        secretNonce: new Uint8Array(Buffer.from(value.n, "base64")),
        secretKeyId: value.k
    });
}

/** Slack's `v0` request signature over the raw body. */
export function signedBySlack(
    secret: string,
    timestamp: string,
    body: string,
    signature: string,
    now = Date.now()
): boolean {
    const at = Number(timestamp);
    if (!secret || !Number.isInteger(at) || Math.abs(now / 1000 - at) > MAX_AGE_SECONDS) {
        return false;
    }
    const expected = Buffer.from(
        `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`
    );
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

const reply = (text: string) =>
    new Response(JSON.stringify({ response_type: "ephemeral", text }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" }
    });

/** Answers a slash command: `/subscribe` follows, `/subscribe off` stops. */
export async function slackCommand(slug: string, request: Request): Promise<Response> {
    const body = await host.requestBody.readCappedBody(request, MAX_BODY);
    if (body === null) return new Response(null, { status: 413 });
    const raw = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
    const page = await prisma.statusPage.findFirst({
        where: { slug, published: true, access: "public", subscribersEnabled: true },
        select: { id: true, title: true, locale: true, slackSigningSecret: true }
    });
    if (!page?.slackSigningSecret) return new Response(null, { status: 404 });
    const secret = await open(page.slackSigningSecret);
    if (!secret) return new Response(null, { status: 404 });
    const signed = signedBySlack(
        secret,
        request.headers.get("x-slack-request-timestamp") ?? "",
        raw,
        request.headers.get("x-slack-signature") ?? ""
    );
    if (!signed) return new Response(null, { status: 401 });
    const form = new URLSearchParams(raw);
    const channel = form.get("channel_id") ?? "";
    if (!/^[A-Z0-9]{5,30}$/.test(channel)) return new Response(null, { status: 400 });
    const locale = page.locale || "en-US";
    const t = statusCatalogs.translator(locale === "es-ES" ? "es-ES" : "en-US", "statusPages");
    const key = { pageId: page.id, channel: SLACK_CHANNEL, destination: channel };
    if ((form.get("text") ?? "").trim().toLowerCase() === "off") {
        await prisma.statusSubscriber.deleteMany({ where: key });
        return reply(t("slack.stopped", { page: page.title }));
    }
    await prisma.statusSubscriber.upsert({
        where: { pageId_channel_destination: key },
        create: { ...key, componentIds: [], token: newToken(), locale, verifiedAt: new Date() },
        update: { verifiedAt: new Date() }
    });
    return reply(t("slack.followed", { page: page.title }));
}

/** Posts one message with the page's bot. False when it did not arrive. */
export async function postToSlack(
    sealedToken: string,
    channel: string,
    text: string
): Promise<boolean> {
    if (!sealedToken) return false;
    try {
        const botToken = await open(sealedToken);
        if (!botToken) return false;
        const answer = await host.safeFetch.configuredRequest(
            "https://slack.com/api/chat.postMessage",
            {
                method: "POST",
                headers: {
                    "content-type": "application/json; charset=utf-8",
                    authorization: `Bearer ${botToken}`
                },
                // Slack reads <...> as markup, so what people typed is escaped.
                body: JSON.stringify({
                    channel,
                    text: text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
                }),
                timeoutMs: 10_000
            },
            { allowPrivate: false }
        );
        const said = (await answer.json().catch(() => null)) as { ok?: boolean } | null;
        return said?.ok === true;
    } catch (caught) {
        console.error("polaris: a Slack message was not sent:", (caught as Error).message);
        return false;
    }
}
