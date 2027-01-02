/**
 * Deleting an account takes the limits written on it: they name it by a plain
 * id, so nothing else removes them.
 */

import { expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    remove: vi.fn(async () => ({})),
    gone: vi.fn(async (_query: unknown) => ({})),
    scopes: vi.fn(async () => ({ count: 1 }))
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findUnique: async () => ({ email: "gone@example.test", isAdmin: false }),
            count: async () => 1,
            delete: db.remove
        },
        setting: { deleteMany: async () => ({ count: 0 }), upsert: db.gone },
        resourceScope: { deleteMany: db.scopes }
    }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/avatar-service", () => ({ discardAvatars: async () => [] }));
vi.mock("@/lib/personal-drive", () => ({ discardPersonalDrive: async () => null }));
vi.mock("@/lib/session-guard", () => ({ revokeSessionsRefusedByRules: vi.fn() }));
vi.mock("@/lib/notifications/session-events", () => ({ notifySessionsClosed: vi.fn() }));
vi.mock("@/lib/device-sessions/sessions", () => ({
    revokeDeviceSession: vi.fn(),
    revokeAllDeviceSessions: vi.fn()
}));
vi.mock("@/lib/extension/sessions", () => ({ revokeExtensionSessions: async () => 0 }));
vi.mock("@/lib/terminal-sessions", () => ({ endTerminalSessions: vi.fn() }));
vi.mock("@polaris/auth", () => ({ markPrincipalsMoved: vi.fn(), updateEnforcedRules: vi.fn() }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/vpn/refresh", () => ({ refreshVpnAccessLater: vi.fn() }));
vi.mock("@/lib/rich-text/mention-service", () => ({ like: vi.fn() }));
vi.mock("@/lib/access/forget", () => ({ forgetPrincipal: vi.fn(), sweepOrphanGrants: vi.fn() }));
vi.mock("@/lib/cloud-servers-host", () => ({ handOverOrgCloudAccounts: vi.fn() }));
vi.mock("@/lib/notifications/app-channels", () => ({ forgetAppNotificationSettings: vi.fn() }));

const { deleteUser } = await import("@/lib/user-admin-service");

it("drops the limits of a deleted account", async () => {
    expect(await deleteUser("admin", "gone")).toEqual({});
    expect(db.remove).toHaveBeenCalled();
    // The services they were signed in to have to hear about it.
    expect(db.gone).toHaveBeenCalledWith(
        expect.objectContaining({ where: { key: "edge-gone.gone" } })
    );
    expect(db.scopes).toHaveBeenCalledWith({
        where: { principalType: "user", principalId: "gone" }
    });
});
