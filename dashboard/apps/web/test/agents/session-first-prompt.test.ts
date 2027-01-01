/**
 * The first prompt of a session whose agent is a full-screen tool typed into
 * through tmux. It either reaches the screen or the session says it did not:
 * a paste the tool was not ready for, and a command that never answers, both
 * used to leave the session on "Starting" with nothing said.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    pastes: 0,
    enters: 0,
    /** How many pastes the tool reads and drops before it has an input box. */
    dropped: 0,
    hang: "" as string,
    ready: true,
    typed: [] as string[],
    screen: "Ask anything",
    /** The Enter the tool starts taking; earlier ones are dropped. */
    takesEnter: 1,
    idled: 0,
    messages: [] as { role: string; body: string }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: vi.fn(async () => null),
            updateMany: vi.fn(async () => {
                mocks.idled += 1;
                return { count: 1 };
            })
        },
        agentSessionEvent: {
            findFirst: vi.fn(async () => (mocks.enters >= mocks.takesEnter ? { id: "e-1" } : null))
        }
    }
}));
vi.mock("@/lib/agents/session-service", async () => ({
    ...(await vi.importActual<typeof import("@/lib/agents/session-service")>("@/lib/agents/session-service")),
    sessionViewById: vi.fn(async () => null),
    addSessionMessage: vi.fn(async (_id: string, role: string, body: string) => {
        mocks.messages.push({ role, body });
    }),
    sessionPlacement: vi.fn(async (id: string) => ({
        id,
        place: "local",
        hostId: null,
        containerId: "container-1",
        workdir: "/work",
        state: "starting",
        cli: "opencode",
        surface: "terminal"
    }))
}));
vi.mock("@/lib/agents/session-ports", async () => ({
    ...(await vi.importActual<typeof import("@/lib/agents/session-ports")>("@/lib/agents/session-ports")),
    withContainerPorts: async (_hostId: unknown, work: (ports: unknown) => unknown) =>
        work({
            runIn: async (_container: string, argv: string[]) => {
                const command = argv.join(" ");
                if (mocks.hang && command.includes(mocks.hang)) return new Promise(() => undefined);
                if (!mocks.ready && command.includes("polaris-agent-started"))
                    return { code: 1, output: "" };
                // What the live container answered: no runner, so nothing is queued.
                if (command.includes("/prompts\"")) return { code: 3, output: "" };
                if (command.includes("capture-pane")) return { code: 0, output: mocks.screen };
                if (command.includes("paste-buffer")) {
                    mocks.pastes += 1;
                    mocks.typed.push(command);
                    if (mocks.pastes > mocks.dropped) mocks.screen = "Ask anything\n> Reply with the single word: hola";
                }
                if (command.includes("send-keys") && command.includes("Enter")) mocks.enters += 1;
                return { code: 0, output: "" };
            }
        })
}));

const { deliverFirstPrompt, deliverHandoff, dropPendingDeliveries } =
    await import("@/lib/agents/session-runtime");

async function deliver(): Promise<void> {
    const done = deliverFirstPrompt("s-1", "Reply with the single word: hola");
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    await done;
}

describe("the first prompt of a typed agent", () => {
    beforeEach(() => {
        Object.assign(mocks, {
            pastes: 0,
            enters: 0,
            dropped: 0,
            hang: "",
            screen: "Ask anything",
            ready: true,
            takesEnter: 1,
            idled: 0
        });
        mocks.typed.length = 0;
        mocks.messages.length = 0;
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("is pasted once and submitted when the screen takes it", async () => {
        await deliver();
        expect(mocks).toMatchObject({ pastes: 1, enters: 1, messages: [] });
    });

    it("is pasted again when the tool dropped it, then submitted once", async () => {
        mocks.dropped = 2;
        await deliver();
        expect(mocks).toMatchObject({ pastes: 3, enters: 1, messages: [] });
    });

    it("says so when the screen never shows it", async () => {
        mocks.dropped = Infinity;
        await deliver();
        expect(mocks.enters).toBe(0);
        expect(mocks.messages).toEqual([
            { role: "system", body: expect.stringContaining("never showed the pasted text") }
        ]);
        expect(console.error).toHaveBeenCalledWith(
            "[agent-session] s-1: first prompt not delivered:",
            expect.any(String)
        );
    });

    it("presses Enter again when the tool dropped it", async () => {
        mocks.takesEnter = 3;
        await deliver();
        expect(mocks).toMatchObject({ pastes: 1, enters: 3, idled: 0, messages: [] });
    });

    it("says so and leaves Starting when the tool never takes it", async () => {
        mocks.takesEnter = Infinity;
        await deliver();
        expect(mocks).toMatchObject({ pastes: 1, idled: 1 });
        expect(mocks.messages).toEqual([
            { role: "system", body: expect.stringContaining("never reported taking it") }
        ]);
    });

    it("says so when the paste never answers", async () => {
        mocks.hang = "paste-buffer";
        await deliver();
        expect(mocks.messages).toEqual([
            { role: "system", body: expect.stringContaining("did not answer in time") }
        ]);
    });

    it("says so when the readiness probe never answers", async () => {
        mocks.hang = "polaris-agent-started";
        await deliver();
        expect(mocks.messages).toEqual([
            { role: "system", body: expect.stringContaining("never opened a terminal") }
        ]);
    });

    it("is called off, with nothing said, once another agent takes over", async () => {
        const file = { path: ".polaris/attachments/conversation.md", text: "said" };
        const session = { id: "s-1" } as Parameters<typeof deliverHandoff>[0];
        mocks.ready = false;
        const first = deliverFirstPrompt("s-1", "first prompt");
        const older = deliverHandoff(session, "older note", file);
        await vi.advanceTimersByTimeAsync(5_000);
        dropPendingDeliveries("s-1");
        const newest = deliverHandoff(session, "> hola", file);
        mocks.ready = true;
        await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
        await Promise.all([first, older, newest]);
        expect(mocks).toMatchObject({ pastes: 1, enters: 1, messages: [] });
        expect(mocks.typed[0]).toContain(Buffer.from("> hola", "utf8").toString("base64"));
    });
});
