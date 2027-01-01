/**
 * What an import makes: each database with its account and data, the services
 * pointed at them, and everything taken back when it cannot go on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as plan from "@/lib/deploy/platform-import/plan";

const createService = vi.fn(
    async (service: { name: string }, _to: unknown, _origin?: unknown) => `svc-${service.name}`
);
const linkServices = vi.fn(async (_to: unknown, _links: unknown) => undefined);
const deployStack = vi.fn(async (_kept: unknown, _owner: string, _actor: string) => undefined);
vi.mock("@/lib/deploy/stack-create", () => ({ createService, linkServices, deployStack }));
const rollBackImport = vi.fn(async (_made: unknown, _owner: string) => undefined);
const createFreshProject = vi.fn(async (_owner: string, name: string, _org: string | null) => ({
    id: `project-${name}`,
    environments: [{ id: "00000000-0000-4000-8000-000000000001" }]
}));
vi.mock("@/lib/deploy/panel-import/import", () => ({ createFreshProject, rollBackImport }));
const copyInto = vi.fn(
    async (_id: string, _owner: string, _actor: string, _from: unknown, _options: unknown) => ({
        operationId: "o"
    })
);
vi.mock("@/lib/database-ops/copy", () => ({ copyInto }));
const addApplicationDomain = vi.fn(
    async (_id: string, _owner: string, input: { hostname: string }) => input.hostname
);
const createEnvironment = vi.fn(async (_project: string, _owner: string, name: string) => ({
    id: `env-${name}`
}));
vi.mock("@/lib/deploy-service", () => ({ addApplicationDomain, createEnvironment }));
const createDatabase = vi.fn(async (_owner: string, input: { name: string }) => ({
    id: `db-${input.name}`
}));
const deployDatabaseAndWait = vi.fn(async (_id: string): Promise<string | null> => null);
vi.mock("@/lib/database-service", () => ({
    createDatabase,
    deployDatabaseAndWait,
    databaseConnection: async () => ({
        host: "new-db",
        port: 5432,
        username: "shop",
        password: "made here",
        database: "shop"
    })
}));
const repoChoiceRefusal = vi.fn(
    async (_who: unknown, _owner: string, _url: string): Promise<string | null> => null
);
vi.mock("@/lib/deploy/repository-access", () => ({ repoChoiceRefusal }));
const bringFiles = vi.fn(async (_id: string, _owner: string, _held: unknown) => undefined);
vi.mock("@/lib/deploy/platform-import/held-files", () => ({ bringFiles }));
vi.mock("@/lib/backups/sources/databases", () => ({ isDumpableEngine: () => true }));
const environmentUpdate = vi.fn(async (_input: unknown) => ({}));
vi.mock("@polaris/db", () => ({ prisma: { environment: { update: environmentUpdate } } }));

const { importPlatform } = await import("@/lib/deploy/platform-import/create");

const service = (name: string, more: Record<string, unknown> = {}): plan.PlatformService =>
    ({
        id: name,
        name,
        code: null,
        image: "nginx:1",
        domains: [],
        aliases: [name],
        group: null,
        groupAliases: [],
        portMap: {},
        variables: [],
        volumes: [],
        files: [],
        notes: [],
        port: null,
        command: null,
        entrypoint: null,
        problem: null,
        ...more
    }) as unknown as plan.PlatformService;
const database = {
    id: "d",
    name: "main",
    engine: "postgres",
    version: "16",
    username: "shop",
    password: "s3cret-enough",
    database: "shop",
    port: 5432,
    aliases: ["old-db"],
    group: null,
    groupAliases: [],
    url: "postgres://shop:s3cret-enough@203.0.113.9:5432/shop"
} as unknown as plan.PlatformDatabase;

const run = (
    services: plan.PlatformService[],
    more: {
        databases?: plan.PlatformDatabase[];
        environments?: string[];
        domains?: boolean;
        without?: string[];
    } = {}
) => {
    const databases = more.databases ?? [];
    const wanted = services.filter((entry) => !more.without?.includes(entry.id));
    const environments = (more.environments ?? ["production"]).map((name) => ({
        name,
        services,
        databases,
        left: []
    }));
    return importPlatform({
        plan: {
            needs: [],
            valuesHidden: false,
            projects: [{ id: "p", name: "Shop", environments }]
        },
        choice: {
            services: new Set(wanted.map((entry) => entry.id)),
            databases: new Map(databases.map((entry) => [entry.id, null])),
            domains: more.domains ?? true
        },
        ownerId: "owner",
        orgId: null,
        chooser: { id: "actor", isAdmin: false },
        targetId: "00000000-0000-4000-8000-0000000000aa"
    });
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("bringing a project from another platform", () => {
    it("copies the data first, then points the services at the new database", async () => {
        const result = await run(
            [
                service("web", {
                    domains: ["shop.example.com"],
                    port: 3000,
                    variables: [
                        { key: "DATABASE_URL", value: "postgres://shop:s3cret-enough@old-db:5432/shop" },
                        { key: "API", value: "http://api" }
                    ]
                }),
                service("api", { portMap: { 80: 8080 } })
            ],
            { databases: [database] }
        );
        expect(createDatabase.mock.calls[0]?.[1]).toMatchObject({
            username: "shop",
            password: "s3cret-enough",
            version: "16"
        });
        expect(copyInto).toHaveBeenCalledWith(
            "db-main",
            "owner",
            "actor",
            { fromUrl: database.url },
            { wait: true }
        );
        expect(copyInto.mock.invocationCallOrder[0]).toBeLessThan(
            createService.mock.invocationCallOrder[0] as number
        );
        const web = createService.mock.calls[0]?.[0] as unknown as plan.PlatformService;
        expect(web.variables.map((one) => one.value)).toEqual([
            "postgres://shop:made%20here@new-db:5432/shop",
            "http://api:8080"
        ]);
        expect(linkServices.mock.calls[0]?.[1]).toEqual([
            { source: "svc-web", target: "db-main" },
            { source: "svc-web", target: "svc-api" }
        ]);
        expect(addApplicationDomain).toHaveBeenCalledWith("svc-web", "owner", {
            hostname: "shop.example.com",
            targetPort: 3000
        });
        expect(result).toEqual({
            projectId: "project-Shop",
            projects: 1,
            services: 2,
            databases: 1,
            domains: ["shop.example.com"],
            warnings: []
        });
    });

    it("goes on past what cannot come, and says each one", async () => {
        copyInto.mockRejectedValueOnce(new Error("refused"));
        repoChoiceRefusal.mockResolvedValueOnce("no");
        addApplicationDomain.mockRejectedValueOnce(new Error("taken"));
        const code = { url: "https://github.com/acme/x", branch: "main", directory: "", dockerfile: null };
        const result = await run(
            [
                service("closed", { code }),
                service("kept", { domains: ["a.example.com"], volumes: [{ name: "v", mountPath: "/v" }] })
            ],
            { databases: [database] }
        );
        expect(result.warnings).toEqual([
            { code: "dataNotCopied", name: "main" },
            { code: "repositoryClosed", name: "closed" },
            { code: "volumesEmpty", name: "kept" },
            { code: "domainTaken", name: "a.example.com" }
        ]);
        expect(result.services).toBe(1);
        expect(rollBackImport).not.toHaveBeenCalled();
    });

    it("reads a database on the same server out of its own container", async () => {
        const held = { container: "shop-db-1", database: "shop", username: "shop", password: "s3cret-enough" };
        await run([], { databases: [{ ...database, url: null, held }] });
        expect(copyInto).toHaveBeenCalledWith(
            "db-main",
            "owner",
            "actor",
            { fromContainer: { ...held, name: "main", engine: "postgres" } },
            { wait: true }
        );
    });

    it("brings files before the first start, and does not start one that lacks them", async () => {
        const volumes = [{ name: "v", mountPath: "/v" }];
        const held = { container: "a", volumes: { "/v": "a_v" } };
        bringFiles.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no room"));
        const result = await run([service("whole", { volumes, held }), service("short", { volumes, held })]);
        expect(bringFiles).toHaveBeenNthCalledWith(1, "svc-whole", "owner", held);
        expect(result.warnings).toEqual([{ code: "filesNotCopied", name: "short" }]);
        await vi.waitFor(() => expect(deployStack).toHaveBeenCalled());
        expect((deployStack.mock.calls[0]?.[0] as { id: string }[]).map((entry) => entry.id)).toEqual(["svc-whole"]);
    });

    it("brings only what was ticked, and no domain when they stay", async () => {
        const result = await run([service("a", { domains: ["a.example.com"] }), service("b")], {
            without: ["b"],
            domains: false
        });
        expect(createService).toHaveBeenCalledTimes(1);
        expect(addApplicationDomain).not.toHaveBeenCalled();
        expect(result.services).toBe(1);
    });

    it("keeps each environment apart, by its own name", async () => {
        await run([service("a")], { environments: ["live", "staging"] });
        expect(environmentUpdate).toHaveBeenCalledWith({
            where: { id: "00000000-0000-4000-8000-000000000001" },
            data: { name: "live", slug: "live" }
        });
        expect(createEnvironment.mock.calls[0]?.[2]).toBe("staging");
        const landed = createService.mock.calls.map(
            (call) => (call[1] as { environmentId: string }).environmentId
        );
        expect(landed).toEqual(["00000000-0000-4000-8000-000000000001", "env-staging"]);
    });

    it("takes back what it made when it cannot go on", async () => {
        linkServices.mockRejectedValueOnce(new Error("gone"));
        await expect(run([service("a")])).rejects.toThrow("gone");
        expect(rollBackImport).toHaveBeenCalledWith(
            expect.objectContaining({ projectId: "project-Shop", applications: ["svc-a"] }),
            "owner"
        );
        expect(deployStack).not.toHaveBeenCalled();
    });
});
