/**
 * The vault's use log for a sign-in by Polar: written only for an item the
 * account can open, with who asked and where, and read back the same way.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    vaultCipher: { findFirst: vi.fn() },
    auditLog: { findMany: vi.fn() },
    user: { findMany: vi.fn(async () => []) }
}));
const recordAudit = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/vault/ciphers", () => ({ reachableCipherFilter: vi.fn(async () => ({})) }));

import { listItemUses, recordItemUse } from "@/lib/vault/access-log";

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const detail = { asker: "agent:a1", by: "Night", site: "site.example" };

beforeEach(() => {
    recordAudit.mockClear();
    db.vaultCipher.findFirst.mockResolvedValue({ id: ITEM });
});

describe("a sign-in in the use log", () => {
    it("is written with who asked and the site", async () => {
        await recordItemUse(USER, ITEM, "polar", detail);
        expect(recordAudit).toHaveBeenCalledWith({
            actorId: USER,
            action: "vault.item.polar_sign_in",
            targetType: "vault-item",
            targetId: ITEM,
            metadata: detail
        });
    });

    it("is not written for an item the account cannot open", async () => {
        db.vaultCipher.findFirst.mockResolvedValue(null);
        await recordItemUse(USER, ITEM, "polar", detail);
        expect(recordAudit).not.toHaveBeenCalled();
    });

    it("reads back with its site and agent, and survives a row it cannot read", async () => {
        const row = { actorId: USER, action: "vault.item.polar_sign_in", at: new Date(0) };
        db.auditLog.findMany.mockResolvedValue([
            { ...row, id: "1", metadata: JSON.stringify(detail) },
            { ...row, id: "2", metadata: "{" }
        ]);
        const [first, second] = await listItemUses(USER, ITEM);
        expect(first).toMatchObject({ use: "polar", polar: { site: "site.example", by: "Night" } });
        expect(second!.polar).toBeUndefined();
    });
});
