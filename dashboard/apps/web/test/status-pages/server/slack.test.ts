/**
 * A Slack slash command: only one signed with the page's secret, and recent,
 * changes who follows it.
 */

import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusPage: { findFirst: vi.fn() },
    statusSubscriber: { upsert: vi.fn(), deleteMany: vi.fn() }
}));
const SIGNING = "fixture-signing-value";
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@polaris-app/status-pages/src/lib/subscriptions", () => ({ newToken: () => "t" }));
vi.mock("@polaris/app-host", () => ({
    host: {
        requestBody: {
            readCappedBody: async (request: Request) =>
                new Uint8Array(await request.arrayBuffer())
        },
        appSecrets: { open: async () => SIGNING }
    }
}));

import { signedBySlack, slackCommand } from "@polaris-app/status-pages/src/lib/slack";

const now = () => Math.floor(Date.now() / 1000);
const sign = (timestamp: number, body: string, secret = SIGNING) =>
    `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;

function command(body: string, signature?: string, at = now()) {
    return new Request("https://polaris.example/api/status-pages/slack/acme", {
        method: "POST",
        body,
        headers: {
            "x-slack-request-timestamp": String(at),
            "x-slack-signature": signature ?? sign(at, body)
        }
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    prisma.statusPage.findFirst.mockResolvedValue({
        id: "p",
        title: "Acme",
        locale: "en-US",
        slackSigningSecret: JSON.stringify({ c: "", n: "", k: "k" })
    });
});

describe("the signature", () => {
    it("is refused when wrong, old or made with an empty secret", () => {
        expect(signedBySlack(SIGNING, String(now()), "a", sign(now(), "a"))).toBe(true);
        expect(signedBySlack(SIGNING, String(now()), "b", sign(now(), "a"))).toBe(false);
        expect(signedBySlack(SIGNING, String(now() - 900), "a", sign(now() - 900, "a"))).toBe(false);
        expect(signedBySlack("", String(now()), "a", sign(now(), "a", ""))).toBe(false);
    });
});

describe("/subscribe", () => {
    it("follows the channel, and off stops it", async () => {
        expect((await slackCommand("acme", command("channel_id=C0123456&text="))).status).toBe(200);
        expect(prisma.statusSubscriber.upsert).toHaveBeenCalledOnce();
        await slackCommand("acme", command("channel_id=C0123456&text=off"));
        expect(prisma.statusSubscriber.deleteMany).toHaveBeenCalledOnce();
    });

    it("changes nothing without a good signature", async () => {
        const answer = await slackCommand("acme", command("channel_id=C0123456", "v0=00"));
        expect(answer.status).toBe(401);
        expect(prisma.statusSubscriber.upsert).not.toHaveBeenCalled();
    });
});
