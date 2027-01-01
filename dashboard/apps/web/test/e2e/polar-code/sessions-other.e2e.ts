/**
 * A Code session on providers other than Anthropic and OpenAI: Gemini CLI, a
 * tool of its own, on a Google AI key, and Polaris's own agent on a Groq key,
 * both answered by the strict scripted providers (stub/providers-stub.mjs).
 *
 * The keys are fixtures. Groq is reached by the dashboard, whose calls to that
 * one host the test's preload moves (stub/redirect.mjs); Gemini CLI is pointed
 * at the same script from inside its machine (ci/session-overlay.sh).
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import * as modelKeys from "@/lib/agents/model-keys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BOOT_MS = 8 * 60_000;

beforeAll(async () => {
    const row = { slug: "groq/e2e-chat", provider: "groq", modelId: "e2e-chat", name: "e2e-chat" };
    await prisma.agentModel.upsert({ where: { slug: row.slug }, create: row, update: row });
    for (const provider of ["google-ai", "groq"]) {
        await modelKeys.createModelKey(modelKeys.INSTANCE, {
            provider,
            name: `E2E ${provider} key`,
            secret: `e2e-key--${provider}--x`,
            config: {}
        });
    }
});

afterAll(async () => {
    await prisma.$disconnect();
});

async function answers(agent: string, model: string | null, expected: string): Promise<void> {
    const sessionId = await s.startSession(`E2E-PROVIDER-${agent} hola`, agent, model);
    try {
        await s.eventually(`${agent} answering in its transcript`, BOOT_MS, async () => {
            const count = await prisma.agentSessionMessage.count({
                where: { sessionId, role: "agent", kind: "text", body: { contains: expected } }
            });
            return count > 0 ? true : null;
        });
    } catch (caught) {
        const session = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { state: true, error: true, detail: true }
        });
        throw new Error(`${agent}: ${(caught as Error).message}; session ${JSON.stringify(session)}`);
    } finally {
        await s.stopSession(sessionId).catch(() => undefined);
    }
    const stopped = await s.eventually(`${agent} stopping`, 120_000, async () => {
        const row = await prisma.agentSession.findUnique({ where: { id: sessionId }, select: { state: true } });
        return row && ["stopped", "failed"].includes(row.state) ? row.state : null;
    });
    expect(stopped).toBeDefined();
}

describe("a Code session on another provider", () => {
    it("Gemini CLI, on a Google AI key", () => answers("gemini", null, "ACK google-ai"));

    it("Polaris's own agent, on a Groq key", () => answers("polaris-native", "groq/e2e-chat", "ACK groq"));
});
