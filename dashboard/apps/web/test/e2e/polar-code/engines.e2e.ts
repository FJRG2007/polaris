/**
 * Every engine Polar Code starts, answering "hola": a real session on this box
 * per engine - Codex on an OpenAI key, Polaris's own agent on the deployment's
 * model endpoint - pointed at the stub model, and a reply from the stub in the
 * session's own transcript. A session that sits on "Starting" or ends in an
 * error fails here instead of in front of the owner (a Codex session once
 * waited forever because the tool was missing from the session image).
 *
 * Claude Code's session, and everything done inside one, is polar-code.e2e.ts.
 * Sessions are started through the public sessions API, as `plr run` does.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { afterAll, describe, expect, it } from "vitest";

/** A session boots a container and installs its agent on its first start. */
const BOOT_MS = 8 * 60_000;

afterAll(async () => {
    await prisma.$disconnect();
});

/**
 * One engine's session: start it with a prompt that carries a marker, then wait
 * for the session's transcript to hold the stub's answer to it (the stub
 * echoes the marker, so the model was sent the prompt). Returns the session's state for the assertions.
 */
async function answersHola(agent: string, model: string | null): Promise<void> {
    const marker = `E2E-HOLA-${agent}`;
    const sessionId = await s.startSession(`${marker} hola`, agent, model);
    try {
        const answer = await s.eventually(`${agent} answering hola in its transcript`, BOOT_MS, async () => {
            const rows = await prisma.agentSessionMessage.findMany({
                where: { sessionId, role: "agent", kind: "text" },
                select: { body: true },
                orderBy: { createdAt: "asc" }
            });
            return rows.find((row) => row.body.includes(`E2E-ACK ${marker} `))?.body ?? null;
        });
        expect(answer).toContain(`E2E-ACK ${marker} `);
    } catch (caught) {
        const session = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { state: true, error: true, detail: true }
        });
        throw new Error(`${agent} did not answer hola: ${(caught as Error).message}; session ${JSON.stringify(session)}\n${s.machineSaid(sessionId)}`);
    } finally {
        // One session runs at a time here; the next engine must not queue behind this one.
        await s.stopSession(sessionId).catch(() => undefined);
        await s.eventually(`${agent} stopping`, 120_000, async () => {
            const row = await prisma.agentSession.findUnique({ where: { id: sessionId }, select: { state: true } });
            return row && ["stopped", "failed"].includes(row.state) ? row.state : null;
        }).catch(() => undefined);
    }
}

describe("every engine answers hola", () => {
    it("Codex, on an OpenAI key", () => answersHola("codex", null));

    it("OpenCode, on the deployment's model endpoint, with Polaris's tools", async () => {
        await answersHola("opencode", "enigma/e2e-model");
        const turn = s.agentTurns(await s.stubRequests()).find((request) =>
            s.userTexts([request]).some((text) => text.includes("E2E-HOLA-opencode"))
        );
        expect(JSON.stringify(turn?.body.tools ?? [])).toMatch(/"name":"polaris[_-]/);
    });

    it("Polaris's own agent, on the deployment's model endpoint", () => answersHola("polaris-native", "enigma/e2e-model"));
});
