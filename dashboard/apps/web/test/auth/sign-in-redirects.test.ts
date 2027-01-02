/**
 * No screen can send the browser round in circles with the sign-in screen.
 *
 * Every file that sends somebody to `/oauth/login` is listed with why it cannot
 * come straight back, so a new one fails here until that has been answered; and
 * for every verdict the session guard can give, the sign-in screen neither sends
 * itself to itself nor on to the screen that refused.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

/** Each sender, and what keeps it from looping. */
const SENDERS: Record<string, string> = {
    "app/(app)/account/security/lockdown-card.tsx": "after closing this session",
    "app/(app)/admin/settings/transfer-card.tsx": "after signing out",
    "app/(embed)/polar/embed/polar-embed.tsx": "a link a person presses",
    "app/(public)/about/page.tsx": "a link a person presses",
    "app/(public)/layout.tsx": "a link a person presses",
    "app/api/desktop/sign-in/route.ts": "a one-off landing with no destination to return to",
    "app/api/instance/handoff/redeem/route.ts": "a one-off landing with no destination to return to",
    "app/api/session/risk/route.ts": "after ending the session",
    "app/edge/authorize/route.ts": "answered by the sign-in screen, below",
    "components/device-accounts.tsx": "adding an account, or after signing out",
    "components/public-chrome.tsx": "a link a person presses",
    "components/session-risk/session-risk-keeper.tsx": "after the session ended",
    "lib/passkey-sign-in.ts": "imports the screen's actions, sends nobody",
    "app/oauth/2fa/actions.ts": "only without a two-factor challenge",
    "app/oauth/accept-invite/invite-code-form.tsx": "a link a person presses",
    "app/oauth/accept-invite/page.tsx": "a link a person presses",
    "app/oauth/authorize/page.tsx": "only without a session",
    "app/oauth/change-password/page.tsx": "only without a session",
    "app/oauth/desktop/page.tsx": "only without a session",
    "app/oauth/devices-in-use/page.tsx": "only without a session or its seat record",
    "app/oauth/enroll/page.tsx": "only without a session",
    "app/oauth/link-elsewhere/page.tsx": "a link a person presses",
    "app/oauth/lock/page.tsx": "only without a session",
    "app/oauth/login/login-form.tsx": "where a failed outside sign-in returns",
    "app/oauth/login/page.tsx": "once, to read the cookies afresh",
    "app/oauth/login/session-restore.tsx": "once, when the device key did not answer",
    "app/oauth/pending/page.tsx": "without a session, or denied, which the guard ends",
    "app/oauth/recover/recover-form.tsx": "a link a person presses",
    "app/oauth/reset/route.ts": "clears every session cookie first",
    "app/oauth/security-key/page.tsx": "only without a session",
    "app/oauth/setup/page.tsx": "once an account exists",
    "app/oauth/step-up/page.tsx": "only without a session",
    "app/oauth/step-up/step-up-view.tsx": "after the action found no session",
    "app/oauth/switch/page.tsx": "only without a session",
    "lib/auth-client.ts": "after signing out",
    "lib/connections/link-flow.ts": "the screen's own address",
    "lib/edge-switch.ts": "adding an account, which the screen never sends on",
    "lib/safe-redirect.ts": "builds the address",
    "lib/session-guard.ts": "answered by the sign-in screen, below",
    "lib/session-seat-gate.ts": "only without a session",
    "lib/session.ts": "answered by the sign-in screen, below"
};

/** Comments name the screen without sending anybody to it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");

const verdict = { current: { ok: false, redirect: "/oauth/login" } as Record<string, unknown> };
vi.mock("@/lib/session-guard", () => ({
    guardSession: async () => verdict.current,
    endStaleSession: vi.fn()
}));
vi.mock("@/lib/session", () => ({
    resolveSession: async () => ({ id: "user-a", sessionId: "session-a", sessionCreatedAt: new Date() })
}));
const sent = { headers: new Headers() };
vi.mock("next/headers", () => ({ headers: async () => sent.headers }));
vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Error(`redirect:${to}`);
    }
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/auth", () => ({
    hasAnyUser: async () => true,
    listDeviceAccounts: async () => [],
    deviceAccountRoom: () => 1,
    MAX_DEVICE_ACCOUNTS: 5
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/security-profile", () => ({ getInstanceSecurityProfile: async () => null }));
vi.mock("@/lib/two-factor-challenge", () => ({ pendingTwoFactorUserId: async () => null }));
vi.mock("@/lib/connections/oauth", () => ({ connectionSignInOffered: async () => false }));
vi.mock("@/lib/chat/e2ee/flag", () => ({
    passwordLockEnabled: () => false,
    sealedChatServed: async () => false
}));
vi.mock("@/lib/phone-country", () => ({ requestPhoneCountry: async () => null }));
vi.mock("@/lib/ip-location", () => ({ locate: vi.fn() }));
vi.mock("@/lib/ended-sessions", () => ({ endedAccounts: async () => [], presentedDigests: () => ({}) }));
vi.mock("@/app/oauth/login/login-form", () => ({ LoginForm: () => null }));
vi.mock("@/app/oauth/login/session-restore", () => ({ SessionRestore: () => null }));
vi.mock("@/components/i18n/messages", () => ({ Messages: () => null }));
vi.mock("@/components/session-risk/risk-status", () => ({ RiskStatus: () => null }));

const { default: LoginPage } = await import("@/app/oauth/login/page");

describe("every way to the sign-in screen", () => {
    it("is listed with why it cannot loop", () => {
        const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
            .filter((file) => /\.tsx?$/.test(file))
            .filter((file) => code(readFileSync(join(SRC, file), "utf8")).includes("/oauth/login"))
            .map((file) => relative(SRC, join(SRC, file)).replaceAll("\\", "/"))
            .sort();
        expect(found).toEqual(Object.keys(SENDERS).sort());
    });
});

/** Every address the guard can answer with, read from its source. */
function guardAnswers(): string[] {
    const guard = readFileSync(join(SRC, "lib/session-guard.ts"), "utf8");
    const literals = [...guard.matchAll(/redirect: "([^"]+)"/g)].map((match) => match[1]!);
    const named = ["session-guard.ts", "session-limits.ts", "two-factor-policy-service.ts"].flatMap(
        (file) =>
            [
                ...readFileSync(join(SRC, "lib", file), "utf8").matchAll(
                    /_PATH = "(\/oauth\/[^"]+)"/g
                )
            ].map((match) => match[1]!)
    );
    return [...new Set([...literals, ...named])];
}

describe("the sign-in screen, for every answer the guard can give", () => {
    beforeEach(() => {
        sent.headers = new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
    });

    const open = async (params: Record<string, string>) => {
        try {
            await LoginPage({ searchParams: Promise.resolve(params) });
            return null;
        } catch (error) {
            return (error as Error).message.replace("redirect:", "");
        }
    };

    it("covers the gates", () => {
        expect(guardAnswers()).toEqual(
            expect.arrayContaining([
                "/oauth/lock",
                "/oauth/pending",
                "/oauth/step-up",
                "/oauth/enroll",
                "/oauth/security-key",
                "/oauth/change-password",
                "/oauth/devices-in-use",
                "/oauth/session-limit"
            ])
        );
    });

    it.each(guardAnswers())("%s: renders, or goes to that gate and nowhere else", async (to) => {
        for (const stale of [false, true]) {
            verdict.current = { ok: false, redirect: to, stale };
            const next = await open({ redirect: "/oauth/authorize?client_id=x" });
            if (!to.startsWith("/oauth/login")) expect(next?.split("?")[0]).toBe(to);
            else if (next !== null) {
                // The one hop to itself, which cannot be taken twice.
                expect(next).toContain("fresh=1");
                expect(await open({ redirect: "/drive", fresh: "1" })).toBeNull();
            }
        }
    });
});
