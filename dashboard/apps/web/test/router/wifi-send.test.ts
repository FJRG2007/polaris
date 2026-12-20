import { beforeEach, describe, expect, it, vi } from "vitest";

const credentials = vi.hoisted(() => ({
    current: {
        ssid: "Home",
        password: "hunter2hunter2",
        hidden: false,
        security: "wpa2wpa3"
    } as { ssid: string; password: string; hidden: boolean; security: string } | null,
    reads: 0
}));
const gate = vi.hoisted(() => ({ refusal: null as { error: string; stepUp: true } | null }));
const audits = vi.hoisted(() => [] as Record<string, unknown>[]);
const sent = vi.hoisted(() => ({
    calls: [] as unknown[][],
    directs: [] as unknown[][],
    fail: null as unknown
}));
const admin = vi.hoisted(() => ({ denied: false }));

vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (admin.denied) throw new Error("NEXT_REDIRECT");
        return { id: "admin-1", sessionId: "session-1" };
    }
}));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => gate.refusal }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: Record<string, unknown>) => void audits.push(event)
}));
vi.mock("@/lib/domain-service", () => ({ sharingBaseUrl: async () => "https://polaris.test" }));
vi.mock("@/lib/router/wifi-share", () => ({
    createLink: vi.fn(),
    listLinks: vi.fn(),
    revokeLink: vi.fn(),
    WifiShareRefusal: class extends Error {
        code = "generic";
    }
}));
vi.mock("@/lib/router/equipment/network-service", () => ({
    wifiCredentials: async () => {
        credentials.reads += 1;
        return credentials.current;
    }
}));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key
}));
vi.mock("@/lib/i18n/translate", () => ({
    translatorFor: () => (key: string, vars?: Record<string, string>) =>
        `${key}:${vars?.name ?? ""}`
}));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/chat/chat-service", () => ({
    openDirect: async (...args: unknown[]) => {
        sent.directs.push(args);
        return "channel-1";
    }
}));
vi.mock("@/lib/chat/messages", () => ({
    send: async (...args: unknown[]) => {
        if (sent.fail) throw sent.fail;
        sent.calls.push(args);
        return "message-1";
    }
}));
vi.mock("@/lib/chat/e2ee/flag", () => ({ chatE2eeState: async () => "on" }));
vi.mock("@/lib/chat/access", () => ({
    ChatAccessError: class ChatAccessError extends Error {
        constructor(readonly text: { key: string }) {
            super(text.key);
        }
        textIn(): string {
            return `refused:${this.text.key}`;
        }
    }
}));

import { ChatAccessError } from "@/lib/chat/access";
import { readComponents } from "@/lib/chat/message-components";
import { prepareWifiSendAction, sendWifiAction } from "@/app/(app)/router/wifi/share-actions";

const ROUTER = "0b9d3d8c-5a0f-4c1e-9d55-3f1c1e1f0a11";
const input = { routerId: ROUTER, networkId: "main", recipientId: "user-2" };

/** The components of the one message that was sent, as the database would store them. */
function stored(): unknown {
    return sent.calls[0]![8];
}

beforeEach(() => {
    credentials.current = {
        ssid: "Home",
        password: "hunter2hunter2",
        hidden: false,
        security: "wpa2wpa3"
    };
    credentials.reads = 0;
    gate.refusal = null;
    audits.length = 0;
    sent.calls.length = 0;
    sent.directs.length = 0;
    sent.fail = null;
    admin.denied = false;
});

describe("sending a Wi-Fi network in chat", () => {
    it("posts a direct message from the sender whose card holds the password", async () => {
        expect(await sendWifiAction(input)).toEqual({});
        expect(sent.directs[0]).toEqual([{ id: "admin-1" }, ["user-2"]]);
        const [actor, message] = sent.calls[0]!;
        expect(actor).toEqual({ id: "admin-1" });
        expect(message).toMatchObject({ channelId: "channel-1" });
        expect(readComponents(stored())).toEqual([
            expect.objectContaining({
                type: "wifi",
                ssid: "Home",
                security: "wpa2wpa3",
                password: "hunter2hunter2",
                hidden: false
            })
        ]);
    });

    it("keeps the password out of the message words and the audit", async () => {
        await sendWifiAction(input);
        expect((sent.calls[0]![1] as { body: string }).body).not.toContain("hunter2");
        expect(JSON.stringify(audits)).not.toContain("hunter2");
        expect(audits[0]).toMatchObject({
            action: "router.equipment.wifi.send",
            targetId: ROUTER,
            metadata: { networkId: "main", recipientId: "user-2" }
        });
    });

    it("is a snapshot: reading the card later never asks the router", async () => {
        await sendWifiAction(input);
        const readsAtSend = credentials.reads;
        credentials.current = { ...credentials.current!, password: "changed-later-1" };
        expect(readComponents(stored())[0]).toMatchObject({ password: "hunter2hunter2" });
        expect(credentials.reads).toBe(readsAtSend);
    });

    it("refuses when this session has not proved itself, and sends nothing", async () => {
        gate.refusal = { error: "confirm", stepUp: true };
        expect(await sendWifiAction(input)).toEqual(gate.refusal);
        expect(credentials.reads).toBe(0);
        expect(sent.calls).toHaveLength(0);
        expect(audits).toHaveLength(0);
    });

    it("is an administrator's alone", async () => {
        admin.denied = true;
        await expect(sendWifiAction(input)).rejects.toThrow("NEXT_REDIRECT");
        expect(sent.calls).toHaveLength(0);
    });

    it("rejects input that is not a router, a network and a person", async () => {
        for (const bad of [
            null,
            {},
            { ...input, routerId: "nope" },
            { ...input, networkId: "../x" },
            { ...input, recipientId: "" }
        ]) {
            expect(await sendWifiAction(bad)).toEqual({ error: "wifiShare.errors.invalid" });
        }
        expect(sent.calls).toHaveLength(0);
    });

    it("does not send to yourself, nor a network with no saved password", async () => {
        expect(await sendWifiAction({ ...input, recipientId: "admin-1" })).toEqual({
            error: "wifiShare.errors.self"
        });
        credentials.current = null;
        expect(await sendWifiAction(input)).toEqual({ error: "wifiShare.errors.missing" });
        expect(sent.calls).toHaveLength(0);
    });

    it("gives chat's reason when the person cannot be messaged", async () => {
        sent.fail = new ChatAccessError({ key: "errors.blocked" } as never);
        expect(await sendWifiAction(input)).toEqual({ error: "refused:errors.blocked" });
        expect(audits).toHaveLength(0);
    });
});

describe("preparing a sealed Wi-Fi card", () => {
    it("hands this browser the network and the conversation, and posts nothing", async () => {
        const answer = await prepareWifiSendAction(input);
        expect(answer).toEqual({
            channelId: "channel-1",
            credentials: credentials.current,
            userId: "admin-1",
            e2ee: "on"
        });
        expect(sent.directs[0]).toEqual([{ id: "admin-1" }, ["user-2"]]);
        // The server never writes a sealed card: it would hold the password in clear.
        expect(sent.calls).toHaveLength(0);
        expect(JSON.stringify(audits)).not.toContain("hunter2");
        expect(audits[0]).toMatchObject({ action: "router.equipment.wifi.send.prepare" });
    });

    it("needs the proof, the administrator, valid input and somebody else", async () => {
        gate.refusal = { error: "confirm", stepUp: true };
        expect(await prepareWifiSendAction(input)).toEqual(gate.refusal);
        gate.refusal = null;
        admin.denied = true;
        await expect(prepareWifiSendAction(input)).rejects.toThrow("NEXT_REDIRECT");
        admin.denied = false;
        expect(await prepareWifiSendAction({ ...input, routerId: "nope" })).toEqual({
            error: "wifiShare.errors.invalid"
        });
        expect(await prepareWifiSendAction({ ...input, recipientId: "admin-1" })).toEqual({
            error: "wifiShare.errors.self"
        });
        expect(sent.directs).toHaveLength(0);
        expect(audits).toHaveLength(0);
    });

    it("hands over nothing for a network with no saved password", async () => {
        credentials.current = null;
        expect(await prepareWifiSendAction(input)).toEqual({ error: "wifiShare.errors.missing" });
        expect(sent.directs).toHaveLength(0);
    });
});
