/**
 * Registry logins signed in with every day: who is told that one stopped
 * working, how often, and what a registry that does not answer changes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { daysUntil, registryFormIssues } from "@/lib/registries/registry-form";

const NOW = new Date("2026-05-10T12:00:00.000Z");
const LOGIN = {
    id: "r1",
    name: "",
    registry: "ghcr.io",
    ownerId: "ana",
    orgId: null as string | null,
    lastTestOk: true as boolean | null,
    expiresAt: null as Date | null,
    updatedAt: new Date("2026-05-01T00:00:00.000Z")
};
const findMany = vi.fn();
const updateMany = vi.fn(async (_input: unknown) => ({ count: 1 }));
const organization = vi.fn();
const probe = vi.fn(async (..._args: unknown[]) => "ok");
const notify = vi.fn(async (_notice: unknown) => undefined);

vi.mock("@polaris/db", () => ({
    prisma: {
        registryCredential: { findMany, updateMany },
        organization: { findUnique: organization },
        user: { findMany: async () => [] }
    }
}));
vi.mock("@/lib/registry-credential-service", () => ({
    opened: () => "token",
    probeRegistryLogin: probe
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string, values?: object) => `${key} ${JSON.stringify(values ?? {})}`
}));

const { sweepRegistryLogins } = await import("@/lib/registries/registry-health");

/** The first read is the logins to test, the second the tokens about to expire. */
function stored(due: unknown[], near: unknown[] = []): void {
    findMany.mockReset();
    findMany.mockResolvedValueOnce(due).mockResolvedValueOnce(near);
}

beforeEach(() => {
    vi.clearAllMocks();
    probe.mockResolvedValue("ok");
    updateMany.mockResolvedValue({ count: 1 });
});

describe("signing in with every login", () => {
    it("tells the owner once when a login is refused", async () => {
        probe.mockResolvedValue("denied");
        stored([LOGIN]);
        await sweepRegistryLogins(NOW);
        expect(notify).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ userId: "ana", event: "deploy.registry" })
        );
        stored([{ ...LOGIN, lastTestOk: false }]);
        await sweepRegistryLogins(NOW);
        expect(notify).toHaveBeenCalledOnce();
    });

    it("says nothing about a registry that did not answer, and keeps the last answer", async () => {
        probe.mockResolvedValue("unreachable");
        stored([LOGIN]);
        await sweepRegistryLogins(NOW);
        expect(updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { lastTestedAt: NOW } })
        );
        expect(notify).not.toHaveBeenCalled();
    });

    it("says nothing about a login replaced while it was being tested", async () => {
        probe.mockResolvedValue("denied");
        updateMany.mockResolvedValue({ count: 0 });
        stored([LOGIN]);
        await sweepRegistryLogins(NOW);
        expect(notify).not.toHaveBeenCalled();
    });

    it("never reaches a private address for somebody who is not an administrator", async () => {
        stored([LOGIN]);
        await sweepRegistryLogins(NOW);
        expect(probe.mock.calls[0]?.[3]).toEqual({ allowPrivate: false });
    });
});

describe("a token about to expire", () => {
    const near = { ...LOGIN, orgId: "acme", expiresAt: new Date("2026-05-12T00:00:00.000Z") };

    it("is announced with the days left, to the organization's owner if its adder left", async () => {
        organization.mockResolvedValue({ ownerId: "boss", members: [] });
        stored([], [near]);
        await sweepRegistryLogins(NOW);
        expect(notify).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                userId: "boss",
                title: expect.stringContaining('"days":2')
            })
        );
    });

    it("is announced by one pass only", async () => {
        updateMany.mockResolvedValue({ count: 0 });
        stored([], [near]);
        await sweepRegistryLogins(NOW);
        expect(notify).not.toHaveBeenCalled();
    });
});

describe("the expiry day", () => {
    const form = {
        kind: "ghcr" as const,
        name: "",
        host: "",
        username: "octo",
        password: "token"
    };

    it("counts whole days", () => {
        expect(["2026-05-10", "2026-05-11", "2026-05-08"].map((day) => daysUntil(day, NOW))).toEqual(
            [0, 1, -2]
        );
    });

    it("takes a real day or none", () => {
        expect(registryFormIssues(form, false)).toEqual({});
        expect(registryFormIssues({ ...form, expires: "" }, false)).toEqual({});
        expect(registryFormIssues({ ...form, expires: "2026-02-28" }, false)).toEqual({});
        expect(registryFormIssues({ ...form, expires: "2026-02-31" }, false)).toEqual({
            expires: "form.expiresInvalid"
        });
    });
});
