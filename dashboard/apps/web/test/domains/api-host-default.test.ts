/**
 * The developer API's default address: Polaris picks `api.` in front of the
 * dashboard's name by itself, and only ever one that leads here. What must never
 * happen is the other half: replacing a name an administrator typed, bringing back
 * one they removed, or taking a name one of their services answers on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const state = {
    appUrl: "https://polaris.example.com" as string | null,
    dns: { status: "unchanged", ip: "203.0.113.10" } as { status: string; ip: string | null },
    services: 0,
    duringDns: null as (() => void) | null
};

vi.mock("@polaris/db", () => ({ prisma: { domain: { count: vi.fn(async () => state.services) } } }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    getSettings: async (keys: string[]) =>
        new Map(keys.flatMap((key) => (settings.has(key) ? [[key, settings.get(key)!] as const] : []))),
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
const provision = vi.fn(async (_host: string) => {
    state.duringDns?.();
    return state.dns;
});
vi.mock("@/lib/domain-dns", () => ({ provisionHostnameDns: provision }));
vi.mock("@/lib/domain-edge", async (original) => ({
    ...(await original<typeof import("@/lib/domain-edge")>()),
    dashboardHosts: async () => ["polaris.example.com"]
}));
vi.mock("@/lib/domain-service", () => ({
    publicAppUrl: async () => state.appUrl,
    setApiDomain: async (host: string) => {
        settings.set("domain.api", host);
        return { ok: true, host };
    }
}));

const { defaultApiHost, ensureApiHost } = await import("@/lib/api-host-default");
const { API_DOMAIN_REMOVED, apiHostname } = await import("@/lib/api-host-edge");
const { apiHostAnswers } = await import("@/lib/api-host-status");

beforeEach(() => {
    settings.clear();
    provision.mockClear();
    state.appUrl = "https://polaris.example.com";
    state.dns = { status: "unchanged", ip: "203.0.113.10" };
    state.services = 0;
    state.duringDns = null;
});

describe("the API's default address", () => {
    it("is api. in front of the dashboard's public name", () => {
        expect(defaultApiHost("https://polaris.example.com/")).toBe("api.polaris.example.com");
        expect(defaultApiHost("http://192.0.2.10:3000")).toBeNull();
        expect(defaultApiHost("http://polaris.local")).toBeNull();
        expect(defaultApiHost(null)).toBeNull();
    });

    it.each(["unchanged", "created"])("is set when its record is %s, and then left alone", async (status) => {
        state.dns = { status, ip: "203.0.113.10" };
        expect(await ensureApiHost()).toBe(1);
        expect(settings.get("domain.api")).toBe("api.polaris.example.com");
        expect(await ensureApiHost()).toBe(0);
        expect(provision).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["manual", "203.0.113.10"],
        ["conflict", "203.0.113.10"],
        ["unchanged", null]
    ])("is not set when the name does not lead here (%s, %s)", async (status, ip) => {
        state.dns = { status, ip };
        expect(await ensureApiHost()).toBe(0);
        expect(settings.has("domain.api")).toBe(false);
    });

    it("never replaces a name an administrator typed", async () => {
        settings.set("domain.api", "developers.example.com");
        expect(await ensureApiHost()).toBe(0);
        expect(provision).not.toHaveBeenCalled();
    });

    it("does not come back once removed, and no screen reads the mark as a name", async () => {
        settings.set("domain.api.default", "api.polaris.example.com");
        settings.set("domain.api", API_DOMAIN_REMOVED);
        expect(await ensureApiHost()).toBe(0);
        expect(settings.get("domain.api")).toBe(API_DOMAIN_REMOVED);
        expect(await apiHostname()).toBeNull();
    });

    it("follows the dashboard to another domain", async () => {
        await ensureApiHost();
        state.appUrl = "https://home.example.org";
        expect(await ensureApiHost()).toBe(1);
        expect(settings.get("domain.api")).toBe("api.home.example.org");
    });

    it("leaves a name one of the services answers on", async () => {
        state.services = 1;
        expect(await ensureApiHost()).toBe(0);
        expect(provision).not.toHaveBeenCalled();
    });

    it("gives way to a name saved while it was asking DNS", async () => {
        state.duringDns = () => settings.set("domain.api", "developers.example.com");
        expect(await ensureApiHost()).toBe(0);
        expect(settings.get("domain.api")).toBe("developers.example.com");
    });
});

describe("whether the API's address is ready to hand out", () => {
    it("is not while the edge has no route or no real certificate for it", () => {
        expect(apiHostAnswers({ notRouted: true })).toBe(false);
        expect(apiHostAnswers({ errorCode: "SELF_SIGNED_CERT_IN_CHAIN" })).toBe(false);
        expect(apiHostAnswers({ errorCode: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" })).toBe(false);
        expect(apiHostAnswers({ errorCode: "ERR_TLS_CERT_ALTNAME_INVALID" })).toBe(false);
    });

    it("is when it answers, or when this server cannot reach its own address", () => {
        expect(apiHostAnswers({})).toBe(true);
        expect(apiHostAnswers({ errorCode: "ECONNREFUSED" })).toBe(true);
    });
});
