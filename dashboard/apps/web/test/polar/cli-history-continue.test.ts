/** Who may carry a CLI's conversation on, and when it is refused. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => ({
    mine: true,
    placement: {} as Record<string, unknown>,
    held: false,
    inUse: false,
    go: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findFirst: async ({ where }: { where: { startedById?: string } }) =>
                where.startedById
                    ? state.mine
                        ? { vendorSessionId: "current" }
                        : null
                    : state.held
                      ? { id: "other" }
                      : null
        }
    }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/session", () => ({ userHasManage: async () => true }));
vi.mock("@/lib/agents/cli-history", () => ({
    SEARCH_MAX: 100,
    CLI_HISTORY_MOST: 100,
    IN_USE_SECONDS: 60,
    historyCli: (cli: string) => cli,
    findScript: () => "find",
    heldScript: () => "held",
    parseFound: () => ({ path: "/t", folder: "/w", age: 3600 })
}));
vi.mock("@/lib/agents/transcript-decoders", () => ({ transcriptDecoder: () => null }));
vi.mock("@/lib/agents/session-runtime", () => ({
    continueConversation: state.go,
    runInSession: async (_id: string, script: string) => ({
        output: script === "held" && state.inUse ? "held" : ""
    })
}));
vi.mock("@/lib/agents/session-transcript", () => ({
    readTranscript: async () => ({ kind: "none" }),
    readableTranscriptPath: () => true
}));
vi.mock("@/lib/agents/session-service", () => ({
    sessionPlacement: async () => state.placement,
    recordSessionConversation: async () => undefined
}));

import { cliHistoryContinue } from "@/lib/polar/code-cli-history";

const ask = () =>
    cliHistoryContinue({ id: "me" } as never, { sessionId: SESSION, id: "older" });

beforeEach(() => {
    vi.clearAllMocks();
    state.mine = true;
    state.held = false;
    state.inUse = false;
    state.placement = { cli: "claude", place: "host", state: "idle", surface: "terminal", workdir: "/w" };
});

describe("continuing a conversation", () => {
    it("goes on in the person's own idle session", async () => {
        expect(await ask()).toEqual({});
        expect(state.go).toHaveBeenCalledWith(SESSION, "older");
    });

    it.each([
        ["notYours", () => (state.mine = false)],
        ["working", () => (state.placement = { ...state.placement, state: "working" })],
        ["chat", () => (state.placement = { ...state.placement, surface: "chat" })],
        ["held", () => (state.held = true)],
        ["held", () => (state.inUse = true)]
    ])("is refused: %s", async (reason, arrange) => {
        arrange();
        expect(await ask()).toEqual({ error: `code.cliHistory.errors.${reason}` });
        expect(state.go).not.toHaveBeenCalled();
    });
});
