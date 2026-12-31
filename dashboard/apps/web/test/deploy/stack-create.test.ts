/**
 * Creating the services of a Compose file: all of them or none, linked where only
 * linked services see each other, and started in the order the file asks for.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";

const environment = { networkMode: "shared", layout: "{}" };
const updates: Record<string, Record<string, unknown>> = {};
vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
                updates[where.id] = data;
            },
            findMany: async () => [{ slug: "db" }]
        },
        managedDatabase: { findMany: async () => [{ slug: "db" }, { slug: "cache" }] },
        environment: { findUnique: async () => environment }
    }
}));
const createApplication = vi.fn(async (_owner: string, input: { name: string }) => ({ id: `id-${input.name}` }));
const deleteApplication = vi.fn(async (_id: string, _owner: string) => undefined);
const saveEnvironmentLayout = vi.fn(async (_env: string, _owner: string, _layout: string) => undefined);
const deployed: string[] = [];
vi.mock("@/lib/deploy-service", () => ({
    createApplication,
    deleteApplication,
    saveEnvironmentLayout,
    deployAndWait: async (id: string) => {
        deployed.push(`start ${id}`);
        await Promise.resolve();
        deployed.push(`end ${id}`);
        if (id === "id-db") throw new Error("no");
        return null;
    }
}));
const createVolume = vi.fn(async (_owner: string, _input: unknown) => ({}));
vi.mock("@/lib/deploy-volume-service", () => ({ createVolume }));
const setEnvVars = vi.fn(async (_s: string, _id: string, _o: string, vars: unknown[]) => vars.length);
vi.mock("@/lib/env-var-service", () => ({ setEnvVars }));
const saveServiceFile = vi.fn(async (_input: unknown) => ({ created: true }));
vi.mock("@/lib/deploy/service-files", () => ({ saveServiceFile }));

const { createStack, deployStack, namesTaken } = await import("@/lib/deploy/stack-create");
const { readStack } = await import("@/lib/deploy/stack-file");
const { directoryInside } = await import("@/lib/git-build-service");

const { services } = readStack({
    directory: "",
    text: `services:
  web:
    build: { context: apps/web, dockerfile: Dockerfile.prod, args: { A: "1" } }
    entrypoint: ["/run.sh"]
    environment: { API: "http://api:80" }
    volumes: ["up:/up"]
    mem_limit: 256m
  api: { image: "nginx:1", depends_on: [db] }
  db: { image: "redis:7" }`
});
const to = {
    environmentId: "env",
    targetId: "target",
    ownerId: "owner",
    keepReleases: false,
    repository: { url: "https://github.com/acme/shop", branch: "main", autoDeploy: true }
};

beforeEach(() => {
    vi.clearAllMocks();
    deployed.length = 0;
    environment.networkMode = "shared";
    environment.layout = "{}";
});

describe("creating the services of a Compose file", () => {
    it("makes each one a service with its own build, limits and variables", async () => {
        await createStack(services, to);
        expect(createApplication.mock.calls[0]?.[1]).toMatchObject({
            name: "web",
            sourceType: "dockerfile",
            publishPort: false,
            autoDeploy: true,
            deployBranch: "main",
            sourceConfig: {
                repoUrl: "https://github.com/acme/shop",
                rootDirectory: "apps/web",
                dockerfilePath: "Dockerfile.prod",
                entrypoint: ["/run.sh"]
            },
            buildConfig: { ownFolder: true, buildArgs: { A: "1" } }
        });
        expect(createApplication.mock.calls[1]?.[1]).toMatchObject({
            sourceType: "image",
            sourceConfig: { imageRef: "nginx:1" },
            autoDeploy: false,
            deployBranch: null
        });
        expect(updates["id-web"]).toMatchObject({ memoryLimitMb: 256, watchPaths: "apps/web/**" });
        expect(createVolume.mock.calls[0]?.[1]).toMatchObject({
            applicationId: "id-web",
            name: "web-up",
            mountPath: "/up",
            kind: "volume"
        });
        expect(saveEnvironmentLayout).not.toHaveBeenCalled();
    });

    it("takes back every one when one cannot be made", async () => {
        createVolume.mockRejectedValueOnce(new Error("no room"));
        const order = [services[2], services[0]] as typeof services;
        await expect(createStack(order, to)).rejects.toThrow("no room");
        expect(deleteApplication.mock.calls.map((call) => call[0]).sort()).toEqual(["id-db", "id-web"]);
        // A variable that was not kept is as good a reason.
        setEnvVars.mockResolvedValueOnce(0);
        await expect(createStack([services[0]] as typeof services, to)).rejects.toThrow("variables");
    });

    it("links the ones that call each other, keeping the links already there", async () => {
        environment.networkMode = "links";
        environment.layout = JSON.stringify({ pos: { a: 1 }, links: [{ source: "x", target: "y" }] });
        await createStack(services, to);
        expect(JSON.parse(saveEnvironmentLayout.mock.calls[0]?.[2] ?? "{}")).toEqual({
            pos: { a: 1 },
            links: [
                { source: "x", target: "y" },
                { source: "id-web", target: "id-api" },
                { source: "id-api", target: "id-db" }
            ]
        });
    });

    it("starts each after what it needs, and goes on past one that fails", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await deployStack(await createStack(services, to), "owner", "user");
        expect(deployed.indexOf("start id-api")).toBeGreaterThan(deployed.indexOf("end id-db"));
        expect(deployed).toContain("end id-web");
        quiet.mockRestore();
    });

    it("knows a name used by a service or a database", async () => {
        expect(await namesTaken("env", ["db", "cache"])).toEqual(["db", "cache"]);
    });
});

describe("a build given one folder", () => {
    it("is never given one outside the source", async () => {
        const dir = await mkdtemp(join(tmpdir(), "polaris-folder-"));
        const outside = await mkdtemp(join(tmpdir(), "polaris-outside-"));
        try {
            await mkdir(join(dir, "api"));
            await writeFile(join(dir, "file"), "");
            await symlink(outside, join(dir, "link"), "junction");
            expect(await directoryInside(dir, "api")).toMatch(/api$/);
            await expect(directoryInside(dir, "link")).rejects.toThrow("outside the source");
            await expect(directoryInside(dir, "../")).rejects.toThrow("outside the source");
            await expect(directoryInside(dir, "file")).rejects.toThrow("no folder");
            await expect(directoryInside(dir, "gone")).rejects.toThrow("no folder");
        } finally {
            await rm(dir, { recursive: true, force: true });
            await rm(outside, { recursive: true, force: true });
        }
    });
});
