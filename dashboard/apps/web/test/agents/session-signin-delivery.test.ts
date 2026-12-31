/** A first prompt is never typed at a sign-in screen: the session asks for the
 *  sign-in instead. */

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    pastes: 0,
    enters: 0,
    /** How many pastes the tool reads and drops before it has an input box. */
    dropped: 0,
    hang: "" as string,
    screen: "How would you like to authenticate for this project?",
    events: [] as string[],
    messages: [] as { role: string; body: string }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: { agentSession: { findUnique: vi.fn(async () => null) } }
}));
vi.mock("@/lib/agents/session-service", async () => ({
    ...(await vi.importActual<typeof import("@/lib/agents/session-service")>("@/lib/agents/session-service")),
    sessionViewById: vi.fn(async () => null),
    recordSessionEvents: vi.fn(async (_id: string, events: { kind: string }[]) => {
        mocks.events.push(...events.map((event) => event.kind));
        return "waiting";
    }),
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
        cli: "gemini",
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
                // What the live container answered: no runner, so nothing is queued.
                if (command.includes("/prompts\"")) return { code: 3, output: "" };
                if (command.includes("capture-pane")) return { code: 0, output: mocks.screen };
                if (command.includes("paste-buffer")) {
                    mocks.pastes += 1;
                    if (mocks.pastes > mocks.dropped) mocks.screen = "Ask anything\n> hola";
                }
                if (command.includes("send-keys") && command.includes("Enter")) mocks.enters += 1;
                return { code: 0, output: "" };
            }
        })
}));

const { deliverFirstPrompt } = await import("@/lib/agents/session-runtime");

async function deliver(): Promise<void> {
    const done = deliverFirstPrompt("s-1", "Reply with the single word: hola");
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    await done;
}

describe("the first prompt of an agent that is not signed in", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("pastes nothing, and asks for the sign-in", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await deliver();
        expect(mocks).toMatchObject({ pastes: 0, enters: 0 });
        expect(mocks.events).toEqual(["signin.needed"]);
        expect(mocks.messages).toEqual([
            { role: "system", body: expect.stringContaining("under AI providers") }
        ]);
    });
});
