/**
 * A destination or project webhook whose URL is already on the list is refused on
 * the server: the URL is stored encrypted, so the page cannot catch the repeat.
 * Scheme, host case, a trailing slash and the default port do not make it new;
 * the path does, since the token lives there.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const enc = new TextEncoder();
const dec = new TextDecoder();
const { notificationDestination, projectWebhook } = vi.hoisted(() => ({
    notificationDestination: { findMany: vi.fn() },
    projectWebhook: { findMany: vi.fn() }
}));

vi.mock("@polaris/db", () => ({ prisma: { notificationDestination, projectWebhook } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({
        ciphertext: enc.encode(value),
        nonce: new Uint8Array([1]),
        keyId: "k1"
    }),
    decryptSecret: (blob: { ciphertext: Uint8Array }) => {
        const text = dec.decode(blob.ciphertext);
        if (text === "unreadable") throw new Error("key changed");
        return text;
    }
}));

const { destinationWithTarget } = await import("@/lib/notifications/destinations");
const { projectWebhookWithUrl } = await import("@/lib/deploy-project-service");

const sealed = (target: string) => ({
    encryptedTarget: enc.encode(target),
    targetNonce: new Uint8Array([1]),
    targetKeyId: "k1"
});

beforeEach(() => vi.clearAllMocks());

describe("destinationWithTarget", () => {
    it("names the destination already posting to that URL, read only from the user's same kind", async () => {
        notificationDestination.findMany.mockResolvedValue([
            { id: "fixture-d0", name: "Broken", ...sealed("unreadable") },
            {
                id: "fixture-d1",
                name: "Team chat",
                ...sealed("https://chat.example.test/hooks/T1/AbC")
            }
        ]);
        const input = {
            kind: "webhook",
            label: "x",
            url: "HTTPS://Chat.Example.test:443/hooks/T1/AbC/",
            format: "auto",
            minLevel: "info"
        } as const;
        expect(await destinationWithTarget("u1", input as never)).toEqual({
            id: "fixture-d1",
            name: "Team chat"
        });
        expect(notificationDestination.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { userId: "u1", kind: "webhook" }, take: 500 })
        );
        const otherToken = { ...input, url: "https://chat.example.test/hooks/T1/abc" };
        expect(await destinationWithTarget("u1", otherToken as never)).toBeNull();
    });

    it("compares a phone number as typed", async () => {
        notificationDestination.findMany.mockResolvedValue([
            { id: "fixture-d2", name: "On call", ...sealed("+34600111222") }
        ]);
        const input = { kind: "sms", label: "x", phone: "+34600111222", minLevel: "info" } as const;
        expect(await destinationWithTarget("u1", input as never)).toEqual({
            id: "fixture-d2",
            name: "On call"
        });
    });
});

describe("projectWebhookWithUrl", () => {
    it("names the project's webhook already posting to that URL", async () => {
        projectWebhook.findMany.mockResolvedValue([
            {
                id: "fixture-w1",
                name: "Deploys",
                encryptedUrl: enc.encode("https://chat.example.test/api/webhooks/1/Tok"),
                urlNonce: new Uint8Array([1]),
                urlKeyId: "k1"
            }
        ]);
        expect(
            await projectWebhookWithUrl("p1", "https://chat.example.test/api/webhooks/1/Tok/")
        ).toEqual({ id: "fixture-w1", name: "Deploys" });
        expect(projectWebhook.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { projectId: "p1" }, take: 500 })
        );
        expect(
            await projectWebhookWithUrl("p1", "https://chat.example.test/api/webhooks/2/Tok")
        ).toBeNull();
    });
});
