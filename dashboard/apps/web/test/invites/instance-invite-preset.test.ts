/**
 * An instance invite that sets the account up before it exists, through the
 * entry points an administrator and the invitee actually use: creating the
 * invite, editing it while it waits, revoking it, and accepting it on the join
 * page.
 *
 * What has to hold:
 * - everything the preset names (role, capabilities, shared things, prefilled
 *   profile) is on the account once it is accepted;
 * - a field the inviter locked is refused when the sign-up changed it, whatever
 *   the form allowed, and the invite stays open;
 * - a pending invite can be edited and revoked, and the edit is what applies;
 * - a failure while applying leaves nothing behind - no account, no grant, and
 *   the invite still open;
 * - an invite with no preset behaves exactly as before.
 */

import { memoryDb } from "../helpers/memory-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "00000000-0000-4000-8000-00000000a001";
const SPACE = "00000000-0000-4000-8000-00000000b001";
const FOREIGN = "00000000-0000-4000-8000-00000000b002";

const db = vi.hoisted(() => ({ current: null as ReturnType<typeof import("../helpers/memory-db").memoryDb> | null }));
const state = vi.hoisted(() => ({
    /** Things the administrator may share, by id. */
    shareable: new Set<string>(),
    /** The tokens handed out, newest last. */
    urls: [] as string[]
}));

vi.mock("@polaris/db", async () => {
    const { memoryDb: make } = await import("../helpers/memory-db");
    db.current = make([
        "invite",
        "role",
        "user",
        "userRole",
        "userPermission",
        "accessGrant",
        "accessGroup",
        "organization"
    ]);
    return { prisma: db.current.client };
});

vi.mock("@polaris/auth", () => ({
    emailOwner: async (email: string) => {
        const users = db.current!.tables.user!;
        return users.find((user) => user.email === email)?.id ?? null;
    },
    seedDefaultRoles: async () => undefined,
    canOn: async () => true,
    setResourceGrant: async () => undefined,
    updateEnforcedRules: async () => undefined,
    provisionUser: async (_auth: unknown, input: { email: string; name: string; username?: string }) => {
        const users = db.current!.tables.user!;
        if (users.some((user) => user.email === input.email)) throw new Error("An account with that email already exists");
        if (input.username && users.some((user) => user.username === input.username)) {
            throw new Error("That username is already taken");
        }
        const row = { id: `user-${users.length + 1}`, email: input.email, name: input.name, username: input.username, emailVerified: false };
        users.push(row);
        return { id: row.id };
    }
}));

vi.mock("@/lib/session", () => ({
    requireAdmin: async () => ({ id: ADMIN, email: "admin@example.test", name: "Admin", isAdmin: true, sessionId: "s" }),
    requireUser: async () => ({ id: ADMIN, email: "admin@example.test", name: "Admin", isAdmin: true, sessionId: "s" })
}));
vi.mock("@/lib/access/sharing-service", () => ({
    requireMayShare: async (_user: unknown, _subject: string, id: string) => {
        if (!state.shareable.has(id)) throw new Error("You cannot share that");
    },
    subjectOrg: async () => null
}));
vi.mock("@/lib/access/grants", () => ({
    GrantError: class GrantError extends Error {},
    writeGrants: async (
        subject: string,
        subjectId: string,
        inputs: { principalId: string; capability: string }[],
        grantedById: string,
        _orgIds: string[],
        tx: { accessGrant: { createMany: (args: unknown) => Promise<unknown> } }
    ) =>
        tx.accessGrant.createMany({
            data: inputs.map((input) => ({ subjectType: subject, subjectId, principalType: "user", ...input, grantedById }))
        })
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/auth-mail", () => ({ sendAuthEmail: async () => ({}), getAuthMailStatus: async () => ({ ready: true }) }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.test" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/network-rules", () => ({ evaluateNetworkRules: async () => ({ allowed: true }) }));
vi.mock("@/lib/connections/suggest-link", () => ({ suggestConnectionLink: async () => undefined }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key,
    adoptRequestLocale: async () => undefined
}));
vi.mock("@/lib/captcha/action-guard", () => ({ captchaRefusal: async () => null, noteActionFailure: async () => undefined }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "198.51.100.7" }));
vi.mock("@/lib/waf-intel-service", () => ({ liftBanOnSignIn: async () => undefined }));
vi.mock("@/lib/pwned-passwords", () => ({ passwordIsBreached: async () => false }));
vi.mock("@/lib/access/thing-search", () => ({ findShareableThings: async () => [] }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@polaris/core/tokens", async (original) => {
    const real = await original<typeof import("@polaris/core/tokens")>();
    return {
        ...real,
        generateToken: () => {
            const token = `token-${state.urls.length + 1}-${"x".repeat(40)}`;
            state.urls.push(token);
            return token;
        }
    };
});

const admin = await import("@/app/(app)/admin/users/actions");
const join = await import("@/app/oauth/accept-invite/actions");
const { listInvites } = await import("@/lib/invite-service");

const tables = () => db.current!.tables;
const latestToken = () => state.urls[state.urls.length - 1]!;

const PRESET = {
    profile: {
        name: { value: "ada lovelace", locked: true },
        username: { value: "ada", locked: false }
    },
    permissions: [{ permission: "chat.use", effect: "allow" }],
    grants: [{ subject: "task.space", subjectId: SPACE, capability: "member", name: "Launch plan" }]
};

const SIGN_UP = { name: "Ada Lovelace", username: "ada", password: "a long and unusual passphrase" };

beforeEach(() => {
    db.current!.reset();
    state.shareable = new Set([SPACE]);
    state.urls = [];
    tables().role!.push({ id: "role-member", name: "member", permissions: "[]" }, { id: "role-guest", name: "guest", permissions: "[]" });
    tables().user!.push({ id: ADMIN, email: "admin@example.test", name: "Admin", isAdmin: true });
});

async function invite(input: Record<string, unknown> = {}) {
    const created = await admin.createInviteAction({ email: "ada@example.test", role: "member", method: "link", ...input });
    expect(created.error).toBeUndefined();
    return created;
}

describe("an instance invite with a preset", () => {
    it("applies the role, capabilities, shared things and profile when accepted", async () => {
        const created = await invite({ preset: PRESET });
        // Stored normalized, and drawn in the pending list.
        const [listed] = await listInvites();
        expect(listed?.preset?.profile.name).toEqual({ value: "Ada Lovelace", locked: true });
        expect(listed?.preset?.grants).toHaveLength(1);

        const result = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP });
        expect(result).toEqual({ email: "ada@example.test" });

        const user = tables().user!.find((row) => row.email === "ada@example.test")!;
        expect(user).toMatchObject({ name: "Ada Lovelace", username: "ada" });
        expect(tables().userRole).toEqual([expect.objectContaining({ userId: user.id, roleId: "role-member" })]);
        expect(tables().userPermission).toEqual([
            expect.objectContaining({ userId: user.id, permission: "chat.use", effect: "allow", setById: ADMIN })
        ]);
        expect(tables().accessGrant).toEqual([
            expect.objectContaining({ subjectId: SPACE, principalId: user.id, capability: "member" })
        ]);
        expect(tables().invite!.find((row) => row.id === created.id)?.acceptedAt).toBeInstanceOf(Date);
    });

    it("refuses a locked field that was changed, and leaves the invite open", async () => {
        await invite({ preset: PRESET });
        const result = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP, name: "Somebody Else" });
        expect(result.error).toBeTruthy();
        expect(tables().user).toHaveLength(1);
        expect(tables().invite![0]?.acceptedAt ?? null).toBeNull();
        // An unlocked one may change.
        const changed = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP, username: "ada_l" });
        expect(changed.email).toBe("ada@example.test");
        expect(tables().user!.find((row) => row.email === "ada@example.test")?.username).toBe("ada_l");
    });

    it("keeps the invited address unless the inviter opened it", async () => {
        await invite();
        const refused = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP, email: "other@example.test" });
        expect(refused.error).toBeTruthy();

        tables().invite!.length = 0;
        await invite({ email: "grace@example.test", preset: { profile: { email: { locked: false } } } });
        const taken = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP, email: "Grace.H@Example.test" });
        expect(taken.email).toBe("grace.h@example.test");
    });

    it("applies the edit made while it was pending", async () => {
        const created = await invite({ preset: PRESET });
        const edited = await admin.editInviteAction(created.id, {
            role: "guest",
            preset: { profile: { username: { value: "lovelace", locked: true } }, permissions: [], grants: [] }
        });
        expect(edited.error).toBeUndefined();

        const result = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP, username: "lovelace" });
        expect(result).toEqual({ email: "ada@example.test" });
        expect(tables().userRole).toEqual([expect.objectContaining({ roleId: "role-guest" })]);
        expect(tables().userPermission).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
        // Accepted now, so it can no longer be edited.
        expect((await admin.editInviteAction(created.id, { role: "member", preset: {} })).error).toBeTruthy();
    });

    it("refuses to save a preset sharing something the administrator cannot share", async () => {
        const created = await admin.createInviteAction({
            email: "ada@example.test",
            role: "member",
            method: "link",
            preset: { grants: [{ subject: "task.space", subjectId: FOREIGN, capability: "member" }] }
        });
        expect(created.error).toBeTruthy();
        expect(tables().invite).toHaveLength(0);
    });

    it("stops working once revoked", async () => {
        const created = await invite({ preset: PRESET });
        await admin.revokeInviteAction(created.id);
        expect(tables().invite).toHaveLength(0);
        const result = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP });
        expect(result.error).toBeTruthy();
        expect(tables().user).toHaveLength(1);
    });

    it("leaves nothing behind when applying it fails halfway", async () => {
        await invite({ preset: PRESET });
        db.current!.failOn = "accessGrant.createMany";
        const result = await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP });
        expect(result.error).toBeTruthy();
        expect(tables().user).toHaveLength(1);
        expect(tables().userRole).toEqual([]);
        expect(tables().userPermission).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
        expect(tables().invite![0]?.acceptedAt ?? null).toBeNull();
        // And the same invite still works afterwards.
        expect((await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP })).email).toBe("ada@example.test");
    });

    it("hands over nothing the administrator can no longer share", async () => {
        await invite({ preset: PRESET });
        state.shareable = new Set();
        expect((await join.acceptInviteAction({ token: latestToken(), ...SIGN_UP })).email).toBe("ada@example.test");
        expect(tables().accessGrant).toEqual([]);
        expect(tables().userPermission).toHaveLength(1);
    });
});

describe("an instance invite with no preset", () => {
    it("is stored without one and accepted exactly as before", async () => {
        await invite();
        expect(tables().invite![0]?.preset).toBeNull();
        const result = await join.acceptInviteAction({ token: latestToken(), name: "Grace", username: "grace", password: SIGN_UP.password });
        expect(result).toEqual({ email: "ada@example.test" });
        expect(tables().userRole).toHaveLength(1);
        expect(tables().userPermission).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
    });
});
