/**
 * Connecting an account on a Git server somebody runs themselves: its address is
 * asked for, checked, and kept with the token.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const user = { id: "u", isAdmin: false };
const saved: Record<string, unknown>[] = [];
class ForgeError extends Error {
    constructor(
        message: string,
        public readonly status: number | null,
        public readonly refusedAddress = false
    ) {
        super(message);
    }
}
const readAccount = vi.fn();
const readGitlabAccount = vi.fn(async () => ({ id: "9", username: "ada", avatarUrl: null }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => user }));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: async () => null }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => Object.assign((key: string) => key, { has: () => true })
}));
vi.mock("@/app/(app)/account/security/action-messages", () => ({
    localized: async (value: unknown) => value
}));
vi.mock("@/lib/presence-activity/lastfm-poll", () => ({ lastfmApiKey: vi.fn() }));
vi.mock("@/lib/connections/lastfm", () => ({}));
vi.mock("@/lib/github-service", () => ({ readGithubAccount: vi.fn() }));
vi.mock("@/lib/integrations/aws-api", () => ({ awsIdentity: vi.fn() }));
vi.mock("@/lib/integrations/vercel-api", () => ({ vercelUser: vi.fn() }));
vi.mock("@/lib/integrations/railway-api", () => ({ railwayAccount: vi.fn() }));
vi.mock("@/lib/code-review/gitlab-api", () => ({ readGitlabAccount }));
vi.mock("@/lib/forges/client", () => ({ readAccount, ForgeError }));
vi.mock("@/lib/connections/store", () => ({
    ConnectionClaimedError: class extends Error {},
    ConnectionLimitError: class extends Error {},
    ConnectionVerifiedError: class extends Error {},
    deleteConnection: vi.fn(),
    saveConnection: async (_id: string, input: Record<string, unknown>) => void saved.push(input),
    saveTypedConnection: vi.fn()
}));

const { connectTokenAction } = await import("@/app/(app)/account/connections/actions");

beforeEach(() => {
    saved.length = 0;
    user.isAdmin = false;
    readAccount.mockReset();
    readAccount.mockResolvedValue({ id: "3", login: "ada", avatarUrl: null });
});

describe("a server of one's own", () => {
    it("keeps the address with the token, and tells its accounts from another's", async () => {
        const result = await connectTokenAction("gitea", " tok ", "git.example.com/");
        expect(result).toEqual({ login: "ada@git.example.com" });
        expect(readAccount).toHaveBeenCalledWith({
            kind: "gitea",
            base: "https://git.example.com",
            token: "tok",
            allowPrivate: false
        });
        expect(saved[0]).toMatchObject({
            provider: "gitea",
            accountId: "https://git.example.com#3",
            credential: { token: "tok", instance: "https://git.example.com" }
        });
    });

    it("asks for the address where there is no server to assume", async () => {
        for (const address of [undefined, "", "http://git.example.com", { a: 1 }])
            expect(await connectTokenAction("gitea", "tok", address)).toEqual({
                error: "connections.errors.serverAddress"
            });
        expect(saved).toEqual([]);
        expect(readAccount).not.toHaveBeenCalled();
    });

    it("takes gitlab.com when none is given, as it always did", async () => {
        for (const address of [undefined, "", "https://gitlab.com/"])
            expect(await connectTokenAction("gitlab", "tok", address)).toEqual({ login: "ada" });
        expect(saved[0]).toMatchObject({ accountId: "9", credential: { token: "tok" } });
        expect(saved[0]?.credential).not.toHaveProperty("instance");
        await connectTokenAction("gitlab", "tok", "https://git.example.com");
        expect(saved.at(-1)?.credential).toHaveProperty("instance", "https://git.example.com");
    });

    it("sends a Bitbucket token to Bitbucket, whatever address comes with it", async () => {
        await connectTokenAction("bitbucket", "tok", "https://git.example.com");
        expect(readAccount.mock.calls[0]?.[0]).toMatchObject({ kind: "bitbucket", base: "https://bitbucket.org" });
        expect(saved[0]).toMatchObject({ credential: { token: "tok", instance: "https://bitbucket.org" } });
    });

    it("says what went wrong, and saves nothing", async () => {
        const says = async (problem: Error) => {
            readAccount.mockRejectedValueOnce(problem);
            return (await connectTokenAction("gitea", "tok", "https://git.example.com")).error;
        };
        expect(await says(new ForgeError("x", 401))).toBe("connections.errors.serverRefusedToken");
        expect(await says(new ForgeError("x", null))).toBe("connections.errors.serverUnreachable");
        expect(await says(new ForgeError("x", 404))).toBe("connections.errors.notThatServer");
        expect(await says(new ForgeError("x", null, true))).toBe("connections.errors.privateServer");
        expect(saved).toEqual([]);
    });

    it("reaches a private network for an administrator", async () => {
        user.isAdmin = true;
        await connectTokenAction("gitea", "tok", "http://192.168.1.20:3000");
        expect(readAccount.mock.calls[0]?.[0]).toMatchObject({ allowPrivate: true });
    });
});
