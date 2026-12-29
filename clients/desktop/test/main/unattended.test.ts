/** Unattended access on this computer: pairing, the poll loop, turning it off (`main/support/unattended`). */

import { describe, expect, it, vi } from "vitest";
import type { UnattendedCall } from "../../src/main/support/session";
import { MAX_UNPROVED, UnattendedAgent, type SavedAccess, type UnattendedDeps } from "../../src/main/support/unattended";

const ORIGIN = "https://polaris.example";
const TOKEN = "A".repeat(40);
const session = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

const offer = (n: number) => ({
    sessionId: session(n),
    viewerName: "Ada",
    ticket: { token: "t", path: "/api/deploy/ws/support" },
    binding: "https://x.polaris.invalid",
    endsAt: 1
});

function harness(overrides: { unsupported?: string; } = {}) {
    let stored: SavedAccess | null = null;
    const answers: object[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const calls: UnattendedCall[] = [];
    let server = ORIGIN;
    const deps: UnattendedDeps = {
        fetch: vi.fn(async (_url: string, init: RequestInit) => {
            bodies.push(JSON.parse(String(init.body)));
            const next = answers.shift();
            if (!next) throw new Error("offline");
            return new Response(JSON.stringify(next), { status: 200 });
        }),
        keep: (saved) => {
            stored = saved;
            return true;
        },
        load: () => stored,
        server: () => server,
        device: () => ({ name: "pc", platform: "win32" }),
        locked: () => false,
        busy: () => false,
        attend: (call) => calls.push(call),
        hangUp: vi.fn(),
        changed: () => undefined,
        unsupported: () => overrides.unsupported ?? null
    };
    const agent = new UnattendedAgent(deps);
    return { agent, deps, answers, bodies, calls, stored: () => stored, move: (to: string) => (server = to) };
}

const approved = (n?: number) => ({ agent: { state: "approved", ownerName: "Grace", offer: n === undefined ? null : offer(n) } });

async function paired(h: ReturnType<typeof harness>) {
    h.answers.push({ pairing: { code: "ABCD2345", token: TOKEN, expiresAt: 1 } });
    await h.agent.allow();
}

describe("unattended access", () => {
    it("shows the code and a key that never leaves this computer", async () => {
        const h = harness();
        await paired(h);
        expect(h.agent.view()).toMatchObject({ phase: "pairing", code: "ABCD-2345" });
        expect(h.agent.approvePath()).toBe("/remote-desktops/unattended?pair=ABCD2345");
        h.answers.push(approved(1));
        await h.agent.poll();
        expect(h.agent.view()).toMatchObject({ phase: "on", code: null, owner: "Grace" });
        const key = h.stored()!.accessKey;
        expect(JSON.stringify(h.bodies)).not.toContain(key);
        expect(h.calls[0]).toMatchObject({ sessionId: session(1), accessKey: key, viewerName: "Ada" });
    });

    it("answers one offer once, and nothing while the app uses another Polaris", async () => {
        const h = harness();
        await paired(h);
        h.answers.push(approved(1), approved(1));
        await h.agent.poll();
        await h.agent.poll();
        expect(h.calls).toHaveLength(1);
        h.move("https://other.example");
        await h.agent.poll();
        expect(h.bodies).toHaveLength(3);
    });

    it("turns off with no network", async () => {
        const h = harness();
        await paired(h);
        h.agent.turnOff();
        expect(h.stored()).toBeNull();
        expect(h.deps.hangUp).toHaveBeenCalled();
        expect(h.agent.view().phase).toBe("off");
    });

    it("forgets everything once Polaris says it was turned off there", async () => {
        const h = harness();
        await paired(h);
        h.answers.push({ agent: { state: "revoked" } });
        await h.agent.poll();
        expect(h.stored()).toBeNull();
        expect(h.agent.view().message).toContain("expired");
    });

    it("stops taking calls after too many without the key", async () => {
        const h = harness();
        await paired(h);
        for (let n = 1; n <= MAX_UNPROVED; n += 1) {
            h.answers.push(approved(n));
            await h.agent.poll();
            h.calls.at(-1)!.done(false);
        }
        h.answers.push(approved(99), { ended: true });
        await h.agent.poll();
        expect(h.calls).toHaveLength(MAX_UNPROVED);
        expect(h.bodies.at(-1)).toMatchObject({ op: "end", id: session(99) });
    });

    it("says why a computer cannot be left unattended", async () => {
        const h = harness({ unsupported: "Not on Wayland." });
        await h.agent.allow();
        expect(h.agent.view()).toMatchObject({ phase: "off", message: "Not on Wayland." });
        expect(h.bodies).toHaveLength(0);
    });
});
