/**
 * The card an invitation arrives as: an ordinary message to each invitee, holding
 * the network, the password and the window, and the join code for an open network.
 */

import { describe, expect, it, vi } from "vitest";
import { wifiQrPayload } from "@/lib/router/wifi-qr";
import { wifiCardSchema } from "@/lib/chat/message-components";

const send = vi.fn(async (..._: unknown[]) => "m1");
vi.mock("@/lib/chat/messages", () => ({ send }));
vi.mock("@/lib/chat/chat-service", () => ({ openDirect: async () => "c1" }));
vi.mock("@/lib/chat/game-server-card", () => ({ escapeLabel: (text: string) => text }));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/i18n/translate", () => ({
    translatorFor: () => (key: string, params: { name: string }) => `${key}:${params.name}`
}));

const { sendWifiCard } = await import("@/lib/chat/wifi-card-post");

describe("an invitation card", () => {
    it("is sent as a message with the password and the window, and never the password in its words", async () => {
        await sendWifiCard({
            senderId: "me",
            recipientId: "ana",
            credentials: { ssid: "Guests", password: "kettle-orbit-92", hidden: false, security: "wpa2" },
            guest: { startsAt: 1000, endsAt: 2000 },
            now: 500
        });
        const [, message, , , , , , , components] = send.mock.calls[0] as unknown[];
        expect(message).toMatchObject({ channelId: "c1", body: "wifiCard.inviteLabel:Guests" });
        const card = (components as object[])[0];
        expect(card).toMatchObject({
            type: "wifi",
            ssid: "Guests",
            password: "kettle-orbit-92",
            guest: { startsAt: 1000, endsAt: 2000 }
        });
        expect(wifiCardSchema.safeParse(card).success).toBe(true);
    });

    it("escapes the join code, and says an open network has no password", () => {
        expect(wifiQrPayload({ ssid: 'a;b:c"d', password: "x\\y,z-long", hidden: false })).toBe(
            'WIFI:T:WPA;S:a\\;b\\:c\\"d;P:x\\\\y\\,z-long;H:false;;'
        );
        expect(wifiQrPayload({ ssid: "Guests", password: "", hidden: false, open: true })).toBe(
            "WIFI:T:nopass;S:Guests;H:false;;"
        );
    });
});
