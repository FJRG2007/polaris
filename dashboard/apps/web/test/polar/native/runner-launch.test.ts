// @vitest-environment node
/**
 * Polaris's own agent on a person's computer: the `session.start` it is sent
 * (bundle path, digest, launch variables), the refusal for a desktop app from
 * before it, the engine choice per computer, and the words a failed start on
 * the runner ends with.
 */
import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const RUNNER = "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e5f";
const USER = "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e62";
const SESSION = "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e60";
const TOKEN = "session-token-0123456789abcdef";
const DIGEST = "a".repeat(64);

const state = vi.hoisted(() => ({
    features: [] as string[] | undefined,
    sent: [] as unknown[],
    bundle: { sha256: "a".repeat(64), bytes: 1234 } as { sha256: string; bytes: number } | null,
    runnerOwner: "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e62"
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => ({
                runnerId: "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e5f",
                startedById: "0190f5d2-6a3b-7c4d-8e5f-0a1b2c3d4e62",
                place: "computer"
            })
        },
        agentRunner: {
            findFirst: async ({ where }: { where: { id: string; userId: string } }) =>
                where.userId === state.runnerOwner
                    ? {
                          id: where.id,
                          name: "Desk",
                          relayNode: "node-1",
                          lastSeenAt: new Date(),
                          capabilities: state.features === undefined ? {} : { features: state.features }
                      }
                    : null
        }
    }
}));
vi.mock("@/lib/live/pg-listener", () => ({
    NOTIFY_PAYLOAD_LIMIT: 8000,
    pgListener: () => ({ listen: () => () => undefined })
}));
vi.mock("@/lib/computers/computer-commands", () => ({
    sendToRunner: async (_runner: string, frame: unknown) => {
        state.sent.push(frame);
        return true;
    }
}));
vi.mock("@/lib/agents/session-service", () => ({
    SessionRefusal: class SessionRefusal extends Error {},
    sessionVendorId: async () => null
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example/" }));
vi.mock("@/lib/polar/preferences", () => ({ polarPreferences: async () => ({ workflowSize: null, maxConcurrentAgents: null }) }));
vi.mock("@/lib/i18n/reader-words", () => ({
    readerWords: async () => (key: string, values?: Record<string, string>) => (values ? `${key}:${JSON.stringify(values)}` : key)
}));
vi.mock("@/lib/polar/native/bundle", async (original) => ({
    ...(await original<typeof import("@/lib/polar/native/bundle")>()),
    nativeBundleFacts: async () => state.bundle
}));

const { startFrame, startOnComputer } = await import("@/lib/computers/computer-sessions");
const { runsNativeAgent } = await import("@/lib/computers/computer-service");
const { nativeRunnerLaunch } = await import("@/lib/agents/native-launch");
const { NATIVE_BUNDLE_ROUTE } = await import("@/lib/polar/native/bundle");
const { toolchainEndDetail } = await import("@/lib/computers/computer-progress");
const choice = await import("@/lib/polar/native/engine-choice");

const session = {
    id: SESSION,
    cli: core.NATIVE_AGENT_CLI,
    command: null,
    modelChoice: { provider: "anthropic", model: "claude-sonnet-4-5", payer: null },
    effort: "high",
    permissionMode: "edits",
    repoFullName: "acme/widgets",
    branch: "polaris/fix",
    baseRef: "main",
    ownerId: USER,
    place: "computer"
} as unknown as Parameters<typeof startOnComputer>[0];

beforeEach(() => {
    state.features = ["toolchain", "native-agent"];
    state.sent = [];
    state.bundle = { sha256: DIGEST, bytes: 1234 };
});

describe("the native launch a runner is sent", () => {
    it("names the bundle by path and digest and carries exactly the agent's launch variables", () => {
        const launch = nativeRunnerLaunch(
            {
                baseUrl: "https://polaris.example/",
                sessionId: SESSION,
                token: TOKEN,
                modelChoice: { provider: "anthropic", model: "claude-sonnet-4-5" },
                effort: "high",
                repoFullName: "acme/widgets"
            },
            { sha256: DIGEST, bytes: 1234 }
        );
        expect(launch).toEqual({
            bundle: { path: NATIVE_BUNDLE_ROUTE, sha256: DIGEST, bytes: 1234 },
            env: {
                POLARIS_URL: "https://polaris.example",
                POLARIS_SESSION_ID: SESSION,
                POLARIS_SESSION_TOKEN: TOKEN,
                POLARIS_MODEL: "anthropic/claude-sonnet-4-5",
                POLARIS_REPOSITORY: "acme/widgets",
                POLARIS_EFFORT: "high"
            }
        });
        expect(core.runnerNativeLaunchSchema.safeParse(launch).success).toBe(true);
    });

    it("puts it on the start frame only when given, and both frames encode", () => {
        const plain = startFrame(session, TOKEN, "https://polaris.example", null);
        expect("native" in plain).toBe(false);
        const launch = nativeRunnerLaunch(
            { baseUrl: "https://polaris.example", sessionId: SESSION, token: TOKEN, modelChoice: null, effort: null, repoFullName: "" },
            { sha256: DIGEST, bytes: 1 }
        );
        const frame = startFrame(session, TOKEN, "https://polaris.example", null, undefined, launch);
        expect(frame).toMatchObject({ type: "session.start", cli: "polaris-native", native: { env: { POLARIS_MODEL: "auto" } } });
        expect(() => core.encodeServerFrame(frame)).not.toThrow();
        expect(() => core.encodeServerFrame(plain)).not.toThrow();
    });
});

describe("startOnComputer with Polaris's own agent", () => {
    it("sends a runner that announced native-agent the launch with the digest of this build", async () => {
        await startOnComputer(session, TOKEN);
        expect(state.sent).toHaveLength(1);
        const frame = state.sent[0] as { native: core.RunnerNativeLaunch; report: { token: string } };
        expect(frame.native.bundle).toEqual({ path: NATIVE_BUNDLE_ROUTE, sha256: DIGEST, bytes: 1234 });
        expect(frame.native.env).toMatchObject({ POLARIS_SESSION_TOKEN: TOKEN, POLARIS_MODEL: "anthropic/claude-sonnet-4-5", POLARIS_URL: "https://polaris.example" });
        expect(core.serverMessageSchema.safeParse({ v: 1, ...frame }).success).toBe(true);
    });

    it("refuses an older desktop app, naming the computer and the update, and sends nothing", async () => {
        state.features = ["toolchain", "local-install"];
        await expect(startOnComputer(session, TOKEN)).rejects.toThrow(/nativeLaunch\.refusedOnComputer.*Desk/);
        state.features = undefined;
        await expect(startOnComputer(session, TOKEN)).rejects.toThrow(/refusedOnComputer/);
        expect(state.sent).toEqual([]);
    });

    it("refuses when this instance has no built bundle", async () => {
        state.bundle = null;
        await expect(startOnComputer(session, TOKEN)).rejects.toThrow("nativeLaunch.notBuilt");
        expect(state.sent).toEqual([]);
    });

    it("leaves every other engine's start as it was, on any runner", async () => {
        state.features = [];
        await startOnComputer({ ...session, cli: "claude" } as typeof session, TOKEN);
        expect("native" in (state.sent[0] as object)).toBe(false);
    });
});

describe("which computers run it", () => {
    it("reads the feature from a runner's stored capabilities", () => {
        expect(runsNativeAgent({ features: ["native-agent"] })).toBe(true);
        expect(runsNativeAgent({ features: ["toolchain"] })).toBe(false);
        expect(runsNativeAgent({})).toBe(false);
        expect(runsNativeAgent(null)).toBe(false);
    });

    const key = { key: "account:a1", kind: "apiKey" as const, engines: ["claude", "opencode"] };

    it("offers native on a computer only when its app runs it, with the update as the reason otherwise", () => {
        const old = choice.engineOptions(key, ["claude", "opencode"], null, true, "computer", false);
        expect(old.find((option) => option.id === choice.NATIVE_ENGINE)?.disabled).toBe("notOnComputer");
        const current = choice.engineOptions(key, ["claude", "opencode"], null, true, "computer", true);
        expect(current.find((option) => option.id === choice.NATIVE_ENGINE)?.disabled).toBeNull();
        expect(choice.nativeRunsOn("local")).toBe(true);
        expect(choice.nativeRunsOn("computer")).toBe(false);
        expect(choice.nativeRunsOn("computer", true)).toBe(true);
    });

    it("honors a native choice on a computer only when its app runs it", () => {
        const input = { source: key, fallback: "claude", setting: choice.NATIVE_ENGINE, override: null, known: ["claude"], installed: null, place: "computer" as const };
        expect(choice.engineFor({ ...input, computerNative: false, enabled: false })).toBe("claude");
        expect(choice.engineFor({ ...input, computerNative: true, enabled: false })).toBe(choice.NATIVE_ENGINE);
        // The switch on (as shipped): a key-paid model is native's on any computer;
        // an older app refuses the start with the update as the reason (BUG-0279).
        expect(choice.engineFor({ ...input, setting: null, computerNative: true, enabled: true })).toBe(choice.NATIVE_ENGINE);
        expect(choice.engineFor({ ...input, setting: null, computerNative: false, enabled: true })).toBe(choice.NATIVE_ENGINE);
    });
});

describe("why a runner could not start it", () => {
    const words = { failure: (code: string) => `failure.${code}`, other: "other", native: (reason: string) => `native.${reason}` };

    it("says each native reason in words, and an unknown one as the general failure", () => {
        expect(toolchainEndDetail("native:digest", words)).toBe("native.digest");
        expect(toolchainEndDetail("native:download", words)).toBe("native.download");
        expect(toolchainEndDetail("native:node", words)).toBe("native.node");
        expect(toolchainEndDetail("native:launch", words)).toBe("native.launch");
        expect(toolchainEndDetail("native:other", words)).toBe("other");
        expect(toolchainEndDetail("native:digest", { failure: words.failure, other: "other" })).toBe("other");
    });
});
