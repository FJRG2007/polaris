/** What an administrator lets services do: where images come from, which folders they open. */

import * as rules from "@/lib/deploy/service-rules-schema";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    stored: null as string | null,
    apps: [] as Record<string, unknown>[],
    hidden: new Set<string>(),
    running: "nginx"
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => state.stored,
    setSetting: async (_key: string, value: string | null) => void (state.stored = value)
}));
vi.mock("@/lib/deploy/managed-projects", () => ({ polarisProjectIds: async () => state.hidden }));
vi.mock("@/lib/deploy/update-scan", () => ({
    imageRefOf: (app: { sourceConfig: string }) =>
        (JSON.parse(app.sourceConfig) as { imageRef?: string }).imageRef ?? null
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        deployment: { findUnique: async () => ({ imageTag: state.running }) },
        application: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                state.apps.find((app) => app.id === where.id) ?? null,
            findMany: async ({ cursor, take }: { cursor?: { id: string }; take: number }) => {
                const from = cursor ? state.apps.findIndex((app) => app.id === cursor.id) + 1 : 0;
                return state.apps.slice(from, from + take);
            }
        }
    }
}));
const service = await import("@/lib/deploy/service-rules");

const app = (id: string, image: string | null, volumes: unknown[] = []) => ({
    id,
    name: id,
    currentDeploymentId: "live",
    sourceType: "image",
    sourceConfig: JSON.stringify(image ? { imageRef: image } : {}),
    volumes,
    environment: { project: { id: "p", name: "Shop", slug: "shop" } }
});
const parse = (input: Partial<rules.ServiceRules>) =>
    rules.serviceRulesSchema.parse({ ...rules.NO_RULES, ...input });

beforeEach(() => Object.assign(state, { stored: null, apps: [], hidden: new Set(), running: "nginx" }));

describe("where an image comes from", () => {
    it.each([
        ["nginx", "docker.io/library/nginx"],
        ["nginx:1.27", "docker.io/library/nginx"],
        ["Acme/web@sha256:abc", "docker.io/acme/web"],
        ["index.docker.io/acme/web:2", "docker.io/acme/web"],
        ["registry.test:5000/web", "registry.test:5000/web"],
        ["ghcr.io/acme/web:v1@sha256:abc", "ghcr.io/acme/web"]
    ])("reads %s as %s", (image, name) => expect(rules.fullImageName(image)).toBe(name));

    it("takes a registry or one account in it, and nothing that only starts the same", () => {
        const { registries } = parse({ registries: [" https://GHCR.io/Acme/ ", "quay.io"] });
        expect(registries).toEqual(["ghcr.io/acme", "quay.io"]);
        const allowed = (image: string) => rules.imageAllowed(image, registries);
        expect(allowed("ghcr.io/acme/web:1")).toBe(true);
        expect(allowed("quay.io/any/thing")).toBe(true);
        expect(allowed("ghcr.io/acme-evil/web")).toBe(false);
        expect(allowed("quay.io.evil.test/web")).toBe(false);
        expect(allowed("nginx")).toBe(false);
        expect(rules.imageAllowed("nginx", [])).toBe(true);
    });

    it.each(["", "ghcr.io/../x", "a b", "ghcr.io/$(id)", "-x"])("refuses %j as a place", (entry) =>
        expect(
            rules.serviceRulesSchema.safeParse({ ...rules.NO_RULES, registries: [entry] }).success
        ).toBe(false)
    );
});

describe("a new release", () => {
    const folder = (source: string) => ({ name: "data", kind: "bind", source });

    it("is refused for a server folder outside its project's own", async () => {
        await service.saveServiceRules(parse({ ownFoldersOnly: true }));
        state.apps = [
            app("own", "nginx", [
                folder("polaris/deploy/shop/web/data"),
                { name: "v", kind: "volume", source: "v" }
            ]),
            app("near", "nginx", [folder("polaris/deploy/shop-2/web")]),
            app("media", "nginx", [folder("media")])
        ];
        await expect(service.holdToServiceRules("own", "nginx")).resolves.toEqual({
            refuseRoot: false
        });
        await expect(service.holdToServiceRules("near", "nginx")).rejects.toThrow(/volume data/);
        await expect(service.holdToServiceRules("media", "nginx")).rejects.toThrow(/volume data/);
    });

    it("is refused for an image from elsewhere, and not when it is built here", async () => {
        await service.saveServiceRules(parse({ registries: ["ghcr.io/acme"], refuseRoot: true }));
        state.apps = [app("web", "nginx")];
        await expect(service.holdToServiceRules("web", "nginx")).rejects.toThrow(/image nginx/);
        await expect(service.holdToServiceRules("web", null)).resolves.toEqual({
            refuseRoot: true
        });
    });

    it("starts the image already running again, and holds one that was changed", async () => {
        await service.saveServiceRules(
            parse({ registries: ["ghcr.io"], ownFoldersOnly: true, refuseRoot: true })
        );
        state.apps = [app("web", "nginx", [folder("media")])];
        await expect(service.holdToServiceRules("web", "nginx", true)).resolves.toEqual({
            refuseRoot: false
        });
        state.running = "nginx:1";
        await expect(service.holdToServiceRules("web", "nginx", true)).rejects.toThrow();
    });

    it("refuses a server folder as it is picked", async () => {
        await expect(service.holdFolderToServiceRules("shop", "data", "media")).resolves.toBeUndefined();
        await service.saveServiceRules(parse({ ownFoldersOnly: true }));
        await expect(service.holdFolderToServiceRules("shop", "data", "media")).rejects.toThrow(/volume data/);
        await expect(
            service.holdFolderToServiceRules("shop", "data", "polaris/deploy/shop/web")
        ).resolves.toBeUndefined();
    });

    it("leaves the apps Polaris set up alone", async () => {
        await service.saveServiceRules(parse({ registries: ["ghcr.io"], refuseRoot: true }));
        state.apps = [app("web", "nginx")];
        state.hidden = new Set(["p"]);
        await expect(service.holdToServiceRules("web", "nginx")).resolves.toEqual({
            refuseRoot: false
        });
    });

    it("is not let through on rules that cannot be read", async () => {
        state.stored = "{";
        await expect(service.holdToServiceRules("web", "nginx")).rejects.toThrow();
    });
});

it("names the first services that break a rule, over many pages", async () => {
    state.apps = [
        ...Array.from({ length: 700 }, (_, at) => app(`ok-${at}`, "ghcr.io/acme/web")),
        ...Array.from({ length: 21 }, (_, at) => app(`bad-${at}`, "nginx"))
    ];
    const found = await service.servicesBreaking(parse({ registries: ["ghcr.io"] }));
    expect(found.services).toHaveLength(20);
    expect(found.more).toBe(true);
    expect(found.services[0]).toMatchObject({
        id: "bad-0",
        project: "Shop",
        rule: "registry",
        subject: "nginx"
    });
});

it("knows a change that opens something from one that only closes", () => {
    const tight = parse({ ownFoldersOnly: true, registries: ["ghcr.io/acme"] });
    expect(rules.loosens(rules.NO_RULES, tight)).toBe(false);
    expect(rules.loosens(tight, rules.NO_RULES)).toBe(true);
    expect(rules.loosens(tight, { ...tight, registries: ["ghcr.io"] })).toBe(true);
    expect(rules.loosens(tight, { ...tight, registries: ["ghcr.io/acme/web"] })).toBe(false);
    expect(rules.loosens(tight, { ...tight, registries: [] })).toBe(true);
});
