/**
 * Asking a second administrator: who counts as one, what a change waiting for
 * them answers, and that every value it moves is shown in words.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const HOUR = 3_600_000;
const db = vi.hoisted(() => ({
    enabled: true,
    admins: [] as { id: string; bannedAt: Date | null; disabledAt: Date | null }[],
    touched: [] as { targetId: string; at: Date }[],
    held: [] as Record<string, unknown>[],
    ran: [] as unknown[][],
    notified: [] as string[],
    state: { isAdmin: false, email: "c@example.com" } as Record<string, unknown> | null
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findMany: async ({ where }: { where: { id?: { not?: string } } }) =>
                db.admins.filter((admin) => admin.id !== where.id?.not),
            findUnique: async () => ({ name: "Ana" }),
            findFirst: async ({ where }: { where: { id: string } }) =>
                db.admins.find((admin) => admin.id === where.id) ?? null
        },
        auditLog: { findMany: async () => db.touched },
        heldChange: {
            findMany: async () => db.held.filter((row) => row.status === "pending"),
            findUnique: async ({ where }: { where: { id: string } }) =>
                db.held.find((row) => row.id === where.id) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const row = { id: `h${db.held.length + 1}`, status: "pending", ...data };
                db.held.push(row);
                return row;
            },
            deleteMany: async () => ({ count: 0 }),
            update: async () => ({}),
            updateMany: async ({
                where,
                data
            }: {
                where: { id: string; requestedById?: string | { not: string } };
                data: Record<string, unknown>;
            }) => {
                const row = db.held.find((one) => one.id === where.id && one.status === "pending");
                const by = where.requestedById;
                const allowed =
                    by === undefined ||
                    (typeof by === "string"
                        ? row?.requestedById === by
                        : row?.requestedById !== by.not);
                if (!row || !allowed) return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/second-person/settings", () => ({
    readSecondPerson: async () => ({ enabled: db.enabled, hours: 24 })
}));
vi.mock("@/lib/second-person/changes", () => ({
    changeOf: () => ({
        input: { parse: (value: unknown) => value, safeParse: (data: unknown) => ({ success: true, data }) },
        state: async () => db.state,
        run: async (...args: unknown[]) => {
            db.ran.push(args);
            return {};
        },
        userOf: (input: { userId: string }) => input.userId
    })
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async ({ userId }: { userId: string }) => void db.notified.push(userId)
}));
vi.mock("@/lib/notification-service", () => ({ resolveCondition: async () => 0 }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string) => key
}));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));

const service = await import("@/lib/second-person/service");
const kinds = await import("@/lib/second-person/kinds");
const words = await import("@/app/(app)/admin/security/held-words");
const { translatorFor } = await import("@/lib/i18n/translate");

const active = (id: string) => ({ id, bannedAt: null, disabledAt: null });
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const promote = (id = "a") => service.secondPerson({ id }, "user.promote", { userId: "c" });

beforeEach(() => {
    db.enabled = true;
    db.admins = [active("a"), active("b")];
    db.touched = [];
    db.held = [];
    db.ran = [];
    db.notified = [];
    db.state = { isAdmin: false, email: "c@example.com" };
});

describe("whether a change waits", () => {
    it("does not while the rule is off", async () => {
        db.enabled = false;
        expect(await promote()).toBeNull();
    });

    it("does not on an instance with one administrator", async () => {
        db.admins = [active("a")];
        expect(await promote()).toBeNull();
    });

    it("waits, tells the other administrator, and asks once", async () => {
        expect(await promote()).toEqual({ error: "secondPerson.asked", held: true });
        expect(await promote()).toEqual({ error: "secondPerson.alreadyAsked", held: true });
        expect(db.notified).toEqual(["b"]);
        expect(db.held).toHaveLength(1);
    });

    it("is not free because the others were just suspended, until a day later", async () => {
        db.admins = [active("a"), { ...active("b"), bannedAt: ago(1) }];
        expect(await promote()).toEqual({ error: "secondPerson.errors.nobodyYet", held: true });
        db.admins = [active("a"), { ...active("b"), bannedAt: ago(25) }];
        expect(await promote()).toBeNull();
    });

    it("does not count an administrator somebody else just reset", async () => {
        db.touched = [{ targetId: "b", at: ago(2) }];
        expect((await service.approversBesides("a")).able).toEqual([]);
        expect(await promote()).toEqual({ error: "secondPerson.errors.nobodyYet", held: true });
    });

    it("is refused while viewing as another account", async () => {
        expect(
            await service.secondPerson(
                { id: "b", viewingAs: { actorId: "a" } },
                "user.promote",
                { userId: "c" }
            )
        ).toEqual({ error: "secondPerson.errors.viewingAs", held: true });
    });
});

describe("answering one", () => {
    beforeEach(async () => {
        await promote();
    });

    it("is never for who asked", async () => {
        expect(await service.decideChange({ id: "a" }, "h1", true)).toEqual({
            error: "secondPerson.errors.own"
        });
        expect(await service.decideChange({ id: "b", viewingAs: { actorId: "a" } }, "h1", true)).toEqual(
            { error: "secondPerson.errors.viewingAs" }
        );
        expect(db.ran).toEqual([]);
    });

    it("runs what was asked, as who asked, once", async () => {
        const both = await Promise.all([
            service.decideChange({ id: "b" }, "h1", true),
            service.decideChange({ id: "b" }, "h1", true)
        ]);
        expect(both.filter((answer) => !answer.error)).toHaveLength(1);
        expect(db.ran).toEqual([["a", { userId: "c" }]]);
    });

    it("does not run what no longer starts from where it did", async () => {
        db.state = { isAdmin: false, email: "somebody-else@example.com" };
        expect(await service.decideChange({ id: "b" }, "h1", true)).toEqual({
            error: "secondPerson.errors.outdated"
        });
        expect(db.ran).toEqual([]);
        expect(db.held[0]!.status).toBe("outdated");
    });

    it("does not run for somebody who stopped being an administrator", async () => {
        db.admins = [active("b")];
        expect(await service.decideChange({ id: "b" }, "h1", true)).toMatchObject({
            error: expect.any(String)
        });
        expect(db.ran).toEqual([]);
    });

    it("is not for an administrator whose own access was just reset", async () => {
        db.touched = [{ targetId: "b", at: ago(1) }];
        expect(await service.decideChange({ id: "b" }, "h1", true)).toEqual({
            error: "secondPerson.errors.tooRecent"
        });
        // Refusing hands nobody anything, so it stays open to them.
        expect(await service.decideChange({ id: "b" }, "h1", false)).toEqual({});
        expect(db.held[0]!.status).toBe("rejected");
    });

    it("is withdrawn only by who asked", async () => {
        expect(await service.withdrawChange({ id: "b" }, "h1")).toEqual({
            error: "secondPerson.errors.decided"
        });
        expect(await service.withdrawChange({ id: "a" }, "h1")).toEqual({});
    });
});

describe("what the approver is shown", () => {
    it("names every value that moves and none that does not", () => {
        expect(
            kinds.differences(
                { mode: "quiet", at: "05:00", times: { low: "05:00", high: "04:00" } },
                { mode: "off", at: "05:00", times: { high: "04:00", low: "05:00" } }
            )
        ).toEqual([{ field: "mode", from: "quiet", to: "off" }]);
    });

    it.each(["en-US", "es-ES"] as const)("has words for every field and value in %s", (locale) => {
        const say = { t: translatorFor(locale, "admin"), tc: translatorFor(locale, "components") };
        const fields: [Parameters<typeof words.fieldLabel>[1], string[]][] = [
            [
                "security.sign-in",
                Object.keys(core.INSTANCE_SECURITY_DEFAULTS).filter(
                    (field) => field !== "secondFactorRiskAccepted"
                )
            ],
            ["security.profile", ["level", "alwaysAsk"]],
            ["security.sessions", Object.keys(core.EMPTY_SESSION_LIMIT_LAYER)],
            ["security.auto-update", Object.keys(core.DEFAULT_AUTO_UPDATE)],
            ["security.fixes", ["critical", "high", "medium", "low", "times"]],
            ["security.second-person", ["enabled", "hours"]]
        ];
        for (const [kind, names] of fields)
            for (const name of names) {
                const label = words.fieldLabel(name, kind, say);
                expect(label, `${kind} ${name}`).not.toBe(name);
                expect(label.length).toBeGreaterThan(1);
            }
        const values: [string, readonly unknown[]][] = [
            ["level", core.SECURITY_PROFILE_CHOICES],
            ["mode", core.AUTO_UPDATE_MODES],
            ["critical", core.SECURITY_UPDATE_TIMINGS],
            ["overflow", core.SESSION_OVERFLOWS],
            ["newDevice", core.NEW_DEVICE_RULES],
            ["requirePhishingResistant", core.PHISHING_RESISTANT_SCOPES],
            ["acceptedFactors", core.SECOND_FACTOR_ENROLLMENTS.map((one) => [one])]
        ];
        for (const [field, all] of values)
            for (const value of all)
                expect(words.fieldValue({ field }, value, say), `${field} ${String(value)}`).not.toBe(
                    String(value)
                );
    });
});
