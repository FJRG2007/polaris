/**
 * "Trust this device" froze the whole page.
 *
 * The save lifted every trusted address from every machine, one machine at a time,
 * inside the request, and a page's server actions run one at a time - so a server that
 * never answered held the next click, the next toggle, everything. Both halves are
 * asserted: the actions answer while the lift is still running, and the lift itself
 * gives up on a machine that does not answer.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = { id: "00000000-0000-7000-8000-00000000000a", name: "Ana Perez" };

class Forbidden extends Error {}
let allowed = true;

vi.mock("@polaris/db", () => ({
    prisma: {
        host: {
            findMany: async () => [
                { id: "stuck", ownerId: "o", sudo: true },
                { id: "fine", ownerId: "o", sudo: true }
            ]
        }
    }
}));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => {
        if (!allowed) throw new Forbidden("missing system.manage");
        return ADMIN;
    },
    userHasManage: async () => true
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/waf-intel-service", () => ({}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/deploy-service", () => ({ syncAppRoutes: async () => undefined }));
vi.mock("@/lib/domain-edge", () => ({ syncDashboardRoute: async () => undefined }));
vi.mock("@/lib/domain-service", () => ({ getPublicIp: async () => "203.0.113.7" }));
vi.mock("@/lib/address-accounts", () => ({ accountsAtAddress: async () => [] }));
vi.mock("@/lib/waf-ban-service", () => ({ getWafJails: async () => [], setWafJails: async () => {} }));
vi.mock("@/lib/waf-analytics-service", () => ({}));
vi.mock("@/lib/waf-anomaly-service", () => ({}));
vi.mock("@/lib/people-search", () => ({ findPeople: vi.fn(), findAccountsAsAdmin: vi.fn(), SHORTEST_SEARCH: 2 }));
vi.mock("@/lib/rich-text/mention-service", () => ({ like: () => ({}) }));
vi.mock("@/lib/privacy-service", () => ({ discoverableBy: async () => new Set() }));
vi.mock("@/lib/blocks", () => ({ blockedBetween: async () => new Set() }));
vi.mock("@/lib/waf-service", () => ({ assertScopeOwner: vi.fn(), getWafRule: vi.fn(), setWafRule: vi.fn() }));
vi.mock("@/lib/deploy/direct-port", () => ({}));
vi.mock("@/lib/deploy/direct-port-close", () => ({ closeDirectPorts: vi.fn() }));

// The lift never finishes: a machine that accepted the connection and went quiet.
const lift = vi.fn((_addresses: readonly string[]) => new Promise<Record<string, boolean>>(() => {}));
const add = vi.fn(async (items: { address: string }[]) => ({
    added: items.map((item) => item.address),
    entries: []
}));
vi.mock("@/lib/waf-trusted-service", () => ({
    addTrusted: add,
    removeTrusted: vi.fn(async () => []),
    replaceTrusted: vi.fn(async (entries: string[]) => entries.slice(-1)),
    listTrusted: async () => [],
    liftTrustedOnHosts: lift
}));

const ended: string[] = [];
vi.mock("@/lib/host-service", () => ({
    getHostConnection: async (id: string) => ({
        address: id,
        port: 22,
        username: "root",
        auth: {},
        hostKey: ""
    })
}));
vi.mock("@polaris/ssh", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    openSshClient: (options: { host: string }) =>
        options.host === "stuck"
            ? new Promise(() => {})
            : Promise.resolve({ end: () => ended.push(options.host) }),
    execCommand: async () => ({ code: 0 })
}));

const actions = await import("../../src/app/(app)/apps/firewall/actions");
const { liftHostBlocks } = await import("../../src/lib/waf-ssh-service");

beforeEach(() => {
    allowed = true;
    lift.mockClear();
    add.mockClear();
});

const answersSoon = <T>(call: Promise<T>) =>
    Promise.race([call, new Promise<"froze">((resolve) => setTimeout(() => resolve("froze"), 500))]);

describe("saving the trusted list", () => {
    it("answers while the machines are still being reached", async () => {
        const result = await answersSoon(actions.addWafTrustedAction([{ address: "198.51.100.8" }]));
        expect(result).not.toBe("froze");
        expect(lift).toHaveBeenCalledWith(["198.51.100.8"]);
    });

    it("the whole-list save lifts only what it added, and answers too", async () => {
        const result = await answersSoon(
            actions.setWafIgnoreListAction(["198.51.100.8", "198.51.100.9"])
        );
        expect(result).toEqual({});
        expect(lift).toHaveBeenCalledWith(["198.51.100.9"]);
    });

    it("refuses an address that is not one, in words, without touching the list", async () => {
        const result = await actions.addWafTrustedAction([{ address: "nope" }]);
        expect(result.error).toBe("errors.addresses");
        expect(add).not.toHaveBeenCalled();
        expect(lift).not.toHaveBeenCalled();
    });

    it("is for operators only", async () => {
        allowed = false;
        await expect(actions.addWafTrustedAction([{ address: "198.51.100.8" }])).rejects.toThrow(Forbidden);
        await expect(actions.removeWafTrustedAction(["198.51.100.8"])).rejects.toThrow(Forbidden);
        expect(add).not.toHaveBeenCalled();
    });
});

describe("lifting a block on the machines", () => {
    it("does not wait for a machine that never answers", async () => {
        ended.length = 0;
        const started = Date.now();
        const result = await liftHostBlocks("198.51.100.8", { timeoutMs: 50 });

        expect(Date.now() - started).toBeLessThan(1000);
        expect(result).toEqual({ hosts: 2, lifted: 1, unreached: 1 });
        expect(ended).toEqual(["fine"]);
    });
});
