/**
 * The same provider sending as the same From address is one sender: adding it
 * again, or moving another sender onto it, is refused before any provider call.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { channel, verifyMailAccount } = vi.hoisted(() => ({
    channel: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    verifyMailAccount: vi.fn()
}));

vi.mock("@polaris/db", () => ({ prisma: { channel } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: () => ({
        ciphertext: new Uint8Array([1]),
        nonce: new Uint8Array([1]),
        keyId: "k1"
    }),
    decryptSecret: () => "secret"
}));
vi.mock("@/lib/mail/verify", () => ({ verifyMailAccount }));

const { createEmailChannel, updateEmailChannel } = await import("@/lib/mail-service");

beforeEach(() => vi.clearAllMocks());

const INPUT = {
    provider: "resend",
    name: "Alerts",
    secret: "re_fixture",
    settings: { from: "Alerts@Example.test" }
};

describe("email senders", () => {
    it("refuses a second sender on the same provider and address, in any case", async () => {
        channel.findFirst.mockResolvedValueOnce({ name: "Ops mail" });
        const result = await createEmailChannel("owner", INPUT);
        expect(result).toEqual({ error: "Already on your list as Ops mail." });
        expect(channel.findFirst).toHaveBeenCalledWith({
            where: {
                ownerId: "owner",
                platform: expect.any(String),
                provider: "resend",
                externalId: { equals: "Alerts@Example.test", mode: "insensitive" }
            },
            select: { name: true }
        });
        expect(channel.create).not.toHaveBeenCalled();
        expect(verifyMailAccount).not.toHaveBeenCalled();
    });

    it("leaves the sender being edited out of the comparison", async () => {
        channel.findFirst
            .mockResolvedValueOnce({ id: "c1", ownerId: "owner", platform: "email" })
            .mockResolvedValueOnce({ name: "Ops mail" });
        const result = await updateEmailChannel("c1", INPUT);
        expect(result).toEqual({ error: "Already on your list as Ops mail." });
        expect(channel.findFirst).toHaveBeenLastCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: { not: "c1" } }) })
        );
        expect(channel.update).not.toHaveBeenCalled();
    });

    it("saves a sender that keeps its own address, even if an older repeat exists", async () => {
        channel.findFirst.mockResolvedValueOnce({
            id: "c1",
            ownerId: "owner",
            platform: "email",
            provider: "resend",
            externalId: "alerts@example.test"
        });
        channel.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            id: "c1",
            status: "connected",
            ...data
        }));
        const result = await updateEmailChannel("c1", { ...INPUT, name: "Renamed" });
        expect(result.error).toBeUndefined();
        expect(channel.findFirst).toHaveBeenCalledTimes(1);
        expect(channel.update).toHaveBeenCalledTimes(1);
    });
});
