/** The link that stands in for a service's password: which addresses may have one, and
 *  that what it carries is what the guard accepts. */

import { takePasswordLink } from "@polaris/core";
import { beforeEach, expect, it, vi } from "vitest";
import { verifyPasswordLink } from "@polaris/core/waf";
import { hashLinkPassword } from "@polaris/core/link-password";

const HASH = await hashLinkPassword("correct horse");
let scope = "all";
let pullRequest: number | null = null;
let requireLogin = false;
let privateAccess: string | null = null;
const stored = vi.fn();
const DOMAINS = [
    { id: "own", hostname: "shop.example.com", pathPrefix: "/app", deploymentId: null },
    { id: "release", hostname: "shop-abc.example.com", pathPrefix: null, deploymentId: "d1" }
];

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findUniqueOrThrow: async (q: { select: { domains?: { where?: { id?: string } } } }) => ({
                edgeConfig: JSON.stringify({ password: { hash: HASH, scope, open: [] } }),
                publishPort: false,
                target: { kind: "local" },
                environment: { pullRequest },
                domains: DOMAINS.filter((one) => {
                    const id = q.select.domains?.where?.id;
                    return !id || one.id === id;
                }).map((one) => ({ ...one, privateAccess }))
            }),
            update: async (query: { data: { edgeConfig: string } }) =>
                stored(JSON.parse(query.data.edgeConfig))
        }
    }
}));
vi.mock("@/lib/waf-service", () => ({ resolveWaf: async () => ({ requireLogin }) }));
vi.mock("@/lib/deploy/router", () => ({ guardSupportsFeature: async () => true }));
vi.mock("@/lib/deploy-service", () => ({ syncAppRoutes: async () => undefined }));

const { readServicePassword, saveServiceReserve, servicePasswordLink } = await import(
    "@/lib/deploy/service-password"
);

const NOW = 1_800_000_000;
const until = (NOW + 3600) * 1000;

beforeEach(() => {
    scope = "all";
    pullRequest = null;
});

it("opens the address it names, for as long as it says", async () => {
    const url = new URL((await servicePasswordLink("app", "own", until))!);
    expect(`${url.origin}${url.pathname}`).toBe("https://shop.example.com/app");
    const { proof } = takePasswordLink(url.pathname + url.search)!;
    const at = { hash: HASH, host: "shop.example.com", now: NOW };
    expect(verifyPasswordLink(proof, at)).toBe(NOW + 3600);
    expect(verifyPasswordLink(proof, { ...at, host: "shop-abc.example.com" })).toBeNull();
});

it("is only for addresses that ask for the password", async () => {
    const listed = async () => (await readServicePassword("app")).addresses.map((one) => one.address);
    expect(await listed()).toEqual(["shop.example.com/app", "shop-abc.example.com"]);
    scope = "previews";
    expect(await listed()).toEqual(["shop-abc.example.com"]);
    expect(await servicePasswordLink("app", "own", until)).toBeNull();
    expect(await servicePasswordLink("app", "somebody-elses", until)).toBeNull();
    pullRequest = 7;
    expect(await listed()).toHaveLength(2);
});

it("offers the one for while nobody can sign in only where somebody has to", async () => {
    const offered = async () => (await readServicePassword("app")).reserve;
    expect(await offered()).toBeNull();
    requireLogin = true;
    expect(await offered()).toBe(false);
    requireLogin = false;
    privateAccess = "{}";
    expect(await offered()).toBe(false);
});

it("keeps that one apart from the service's own", async () => {
    await saveServiceReserve("app", "the reserve one");
    expect(stored).toHaveBeenLastCalledWith(
        expect.objectContaining({
            password: { hash: HASH, scope: "all", open: [] },
            reserve: { hash: expect.stringMatching(/^scrypt\$/) }
        })
    );
    await saveServiceReserve("app", null);
    expect(stored).toHaveBeenLastCalledWith(expect.objectContaining({ reserve: null }));
});
