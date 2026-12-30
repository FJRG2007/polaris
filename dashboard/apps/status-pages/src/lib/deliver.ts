/**
 * One message to one subscriber's address or webhook, and the address a page is
 * reached at. An account's notification goes through `lib/notices`.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { webhookPayload, type PublicChannel } from "../model/subscriptions";

/** A page's public address: its own domain, else this Polaris. */
export async function pageAddress(page: {
    slug: string;
    customDomain: string | null;
}): Promise<string> {
    const base = page.customDomain
        ? `https://${page.customDomain}`
        : (await host.domainService.appBaseUrl()).replace(/\/+$/, "");
    return `${base}/status/${page.slug}`;
}

/** Sends one message. False when it did not arrive; never throws. */
export async function sendTo(
    target: { channel: PublicChannel; destination: string },
    message: {
        subject: string;
        text: string;
        fields: Readonly<Record<string, unknown>>;
        unsubscribeUrl?: string;
    }
): Promise<boolean> {
    try {
        if (target.channel === "email") {
            const sent = await host.authMail.sendAuthEmail(
                {
                    to: target.destination,
                    subject: message.subject,
                    text: message.text,
                    // RFC 8058: the mail client's own unsubscribe button.
                    ...(message.unsubscribeUrl
                        ? {
                              headers: {
                                  "List-Unsubscribe": `<${message.unsubscribeUrl}>`,
                                  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
                              }
                          }
                        : {})
                },
                // The words are the page owner's, so no receipt vouches for them.
                null
            );
            return !sent.error;
        }
        const answer = await host.safeFetch.configuredRequest(
            target.destination,
            {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(webhookPayload(target.channel, message.text, message.fields)),
                timeoutMs: 10_000
            },
            // A visitor typed this URL: it never reaches a private address.
            { allowPrivate: false }
        );
        await answer.body?.cancel();
        return answer.ok;
    } catch (caught) {
        console.error("polaris: a status page message was not sent:", (caught as Error).message);
        return false;
    }
}
