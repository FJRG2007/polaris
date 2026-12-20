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
 * One engine's session: start it with a prompt that carries a marker, wait for
 * the stub to be sent that marker, then for the session's transcript to hold
 * the stub's answer to it. Returns the session's state for the assertions.
 */
async function answersHola(agent: string, model: string | null): Promise<void> {
    const marker = `E2E-HOLA-${agent}`;
    const sessionId = await s.startSession(`${marker} hola`, agent, model);
    try {
        const sent = await s.stubReceived(marker, BOOT_MS);
        expect(sent).toContain("hola");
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
        throw new Error(`${agent} did not answer hola: ${(caught as Error).message}; session ${JSON.stringify(session)}`);
    }
}

describe("every engine answers hola", () => {
    it("Codex, on an OpenAI key", () => answersHola("codex", null));

    it("Polaris's own agent, on the deployment's model endpoint", () => answersHola("polaris-native", "enigma/e2e-model"));
});
