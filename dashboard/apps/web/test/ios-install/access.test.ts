/** Who may do what: the links iOS follows with no session, and the routes that need one. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, redirected } = vi.hoisted(() => ({
    session: { user: null as { id: string; isAdmin: boolean } | null },
    redirected: new Error("redirected")
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key" }) }));
vi.mock("@/lib/api-session", () => ({
    apiUser: async () => session.user ?? new Response(null, { status: 401 })
}));
vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!session.user?.isAdmin) throw redirected;
        return session.user;
    }
}));
const saveAccount = vi.fn();
const removeAccount = vi.fn();
vi.mock("@/lib/ios-install/account", () => ({
    saveAccount,
    removeAccount,
    provision: vi.fn(),
    readAccount: vi.fn(async () => null),
    accountInput: { safeParse: () => ({ success: false }) }
}));
vi.mock("@/lib/ios-install/origin", () => ({ installOrigin: async () => "https://polaris.example.com" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/public-limit", () => ({ publicLimit: async () => null }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

import { readLink, signLink } from "@/lib/ios-install/tokens";

beforeEach(() => {
    session.user = null;
    vi.clearAllMocks();
});

describe("signed links", () => {
    it("name their member, for one purpose, until they expire", () => {
        const token = signLink("u1", "install", 1000, 5000);
        expect(readLink(token, "install", 5500)).toBe("u1");
        expect(readLink(token, "enroll", 5500)).toBeNull();
        expect(readLink(token, "install", 6001)).toBeNull();
        const [body, mac] = token.split(".");
        const forged = Buffer.from(JSON.stringify({ u: "u2", p: "install", e: 9e15 })).toString("base64url");
        expect(readLink(`${forged}.${mac}`, "install", 5500)).toBeNull();
        expect(readLink(`${body}.`, "install", 5500)).toBeNull();
        expect(readLink(null, "install")).toBeNull();
    });
});

describe("routes and actions", () => {
    it("refuse the enrollment profile to nobody signed in", async () => {
        const { GET } = await import("@/app/api/mobile/ios/enroll/route");
        const response = await GET(new Request("https://polaris.example.com/api/mobile/ios/enroll"));
        expect(response.status).toBe(401);
    });

    it("refuse a posted device, a manifest and the app without their link", async () => {
        const enroll = await import("@/app/api/mobile/ios/enroll/callback/route");
        const manifest = await import("@/app/api/mobile/ios/manifest/route");
        const ipa = await import("@/app/api/mobile/ios/ipa/route");
        const url = "https://polaris.example.com/x?t=forged.link";
        expect((await enroll.POST(new Request(url, { method: "POST", body: "x" }))).status).toBe(403);
        expect((await manifest.GET(new Request(url))).status).toBe(403);
        expect((await ipa.GET(new Request(url))).status).toBe(403);
    });

    it("keep the Apple account to administrators", async () => {
        const actions = await import("@/app/(app)/admin/integrations/iphone/actions");
        session.user = { id: "u1", isAdmin: false };
        await expect(actions.saveAppleAccountAction({})).rejects.toBe(redirected);
        await expect(actions.removeAppleAccountAction()).rejects.toBe(redirected);
        await expect(actions.checkAppleAccountAction()).rejects.toBe(redirected);
        expect(saveAccount).not.toHaveBeenCalled();
        expect(removeAccount).not.toHaveBeenCalled();
    });
});
