/**
 * Sending a Wi-Fi network to somebody in Polaris: a direct message from whoever
 * sends it, with a card under it holding the network as it is now.
 *
 * An ordinary message, so it is unread, bumps the conversation and alerts as any
 * direct message does, and it passes the same checks one typed by hand would
 * (blocks, who may message whom). The card is a snapshot: the router is never
 * read again, so a password changed later is not shown, and the card says so.
 * The words of the message hold the network's name and never the password.
 *
 * A sealed conversation cannot carry it: the card would hold the password in
 * clear on the server, so the send is refused (`ChatRuleError`, `errors.sealedOnly`).
 */

import * as messages from "./messages";
import { openDirect } from "./chat-service";
import { escapeLabel } from "./game-server-card";
import { translatorFor } from "@/lib/i18n/translate";
import { getUserLocale } from "@/lib/i18n/locale-service";
import type { WifiShareCredentials } from "@/lib/router/wifi-share";

/**
 * @returns The id of the message that carries the card.
 * @throws A `ChatAccessError` when the person cannot be messaged this way.
 */
export async function sendWifiCard(input: {
    readonly senderId: string;
    readonly recipientId: string;
    readonly credentials: WifiShareCredentials;
    readonly now?: number;
    /** An invitation to a guest network, rather than the network alone. */
    readonly guest?: { readonly startsAt: number; readonly endsAt: number | null };
}): Promise<string> {
    const actor = { id: input.senderId };
    const t = translatorFor(await getUserLocale(input.recipientId), "chat");
    const words = escapeLabel(t(input.guest ? "wifiCard.inviteLabel" : "wifiCard.label", { name: input.credentials.ssid }));
    const channelId = await openDirect(actor, [input.recipientId]);
    return messages.send(
        actor,
        { channelId, body: words || "Wi-Fi", replyToId: null },
        [],
        null,
        null,
        null,
        null,
        null,
        [
            {
                type: "wifi",
                ssid: input.credentials.ssid,
                security: input.credentials.security,
                password: input.credentials.password,
                hidden: input.credentials.hidden,
                sentAt: input.now ?? Date.now(),
                ...(input.guest ? { guest: input.guest } : {})
            }
        ]
    );
}
