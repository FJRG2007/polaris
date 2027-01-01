/**
 * Spending limits (docs/polar-use-cases.md, S5): an always-on agent woken by its
 * own signed webhook, and a gateway app's key, each stop at their limit and
 * nothing more reaches the model. Runs on the dashboard the night scenarios left
 * running, whose model hosts are the stubs.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { randomUUID } from "node:crypto";
import { createApiKey } from "@polaris/auth";
import { createApiKeySchema } from "@polaris/core";
import { afterAll, describe, expect, it } from "vitest";
import * as agents from "@/lib/polar/always-on/service";
import * as profiles from "@/lib/polar/gateway/profiles";
import * as sign from "@/lib/agents/session-webhook-sign";

/** How many requests the model was sent that carry `marker`. */
const sent = async (marker: string) =>
    (await s.stubRequests()).filter((request) => JSON.stringify(request.body).includes(marker)).length;

afterAll(() => prisma.$disconnect());

describe("a spending limit", () => {
    let limited = "";
    it("S5: an always-on agent over its limit is not woken and calls no model", { timeout: 300_000 }, async () => {
        const { userId } = s.readSeed();
        const made = await agents.createAlwaysOn(
            userId,
            { name: `S5 ${randomUUID().slice(0, 8)}`, instructions: "Say what arrived, in one line." },
            null
        );
        if (typeof made === "string") throw new Error(made);
        limited = made.id;
        expect(
            await agents.updateAlwaysOn(userId, made.id, {
                triggers: { webhook: true },
                limits: { spendPerDay: 0.01, minIntervalMinutes: 5 }
            })
        ).toBeNull();
        const secret = (await agents.webhookSecret(userId, made.id))!;
        const { hookPublicId } = (await prisma.polarAgent.findUnique({
            where: { id: made.id },
            select: { hookPublicId: true }
        }))!;

        const wake = async (marker: string) => {
            const body = JSON.stringify({ note: marker });
            const timestamp = String(Math.floor(Date.now() / 1000));
            const delivery = randomUUID();
            const answer = await fetch(`${s.BASE_URL}/api/hooks/agents/${hookPublicId}`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    [sign.TIMESTAMP_HEADER]: timestamp,
                    [sign.DELIVERY_HEADER]: delivery,
                    [sign.SIGNATURE_HEADER]: sign.signWebhook(secret, timestamp, delivery, body)
                },
                body
            });
            return answer.status;
        };

        expect(await wake("S5-FIRST")).toBe(202);
        const run = await s.eventually("the first run ending", 180_000, () =>
            prisma.polarAgentRun.findFirst({
                where: { agentId: made.id, finishedAt: { not: null } },
                select: { id: true, costUsd: true }
            })
        );
        const before = await sent("S5-FIRST");
        expect(before).toBeGreaterThan(0);
        // The fixture model may have no listed price, and a run without one costs
        // nothing; the day's spending is then written on the run that was made.
        if ((run.costUsd ?? 0) < 0.01)
            await prisma.polarAgentRun.update({ where: { id: run.id }, data: { costUsd: 0.02 } });

        expect(await wake("S5-SECOND")).toBe(409);
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        expect(await sent("S5-SECOND")).toBe(0);
        expect(await sent("S5-FIRST")).toBe(before);
        expect(await prisma.polarAgentRun.count({ where: { agentId: made.id } })).toBe(1);
    });

    it("S5: the agent's page says it stopped at its spending limit", async () => {
        const { userId } = s.readSeed();
        const page = await agents.agentDetail(userId, limited);
        expect(page?.limit?.reason).toBe("spend");
        expect(Date.parse(page!.limit!.resumesAt)).toBeGreaterThan(Date.now());
    });

    it("S5: a gateway app over its limit is refused before the model", { timeout: 120_000 }, async () => {
        const { userId } = s.readSeed();
        const name = `limited app ${randomUUID().slice(0, 8)}`;
        const key = await createApiKey(userId, createApiKeySchema.parse({ name, scopes: ["polar.use"] }));
        const profile = await profiles.createProfile(
            userId,
            profiles.profileInputSchema.parse({ name, monthlyRequests: 1 })
        );
        if (typeof profile === "string") throw new Error(profile);
        expect(await profiles.setKeyProfile(userId, key.id, profile.id)).toBe(true);
        const ask = (marker: string) =>
            fetch(`${s.BASE_URL}/api/polar/v1/chat/completions`, {
                method: "POST",
                headers: { authorization: `Bearer ${key.secret}`, "content-type": "application/json" },
                body: JSON.stringify({
                    model: "enigma/e2e-model",
                    messages: [{ role: "user", content: `${marker} hello` }]
                })
            });

        expect((await ask("S5-APP-0")).status).toBe(200);
        // The call is counted once its usage row is written, just after the answer.
        let marker = "";
        let attempt = 0;
        const refused = await s.eventually(
            "the key being refused",
            60_000,
            async () => {
                marker = `S5-APP-${++attempt}`;
                const answer = await ask(marker);
                return answer.status >= 400 ? answer : null;
            },
            2_000
        );
        expect(refused.status).toBe(429);
        expect(await refused.text()).toMatch(/limit/i);
        expect(await sent(marker)).toBe(0);
    });
});
