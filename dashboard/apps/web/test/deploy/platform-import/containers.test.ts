/**
 * Containers that already run on a server, read as what would be made of them:
 * what each was given and not what its image had, its files, and the databases
 * inside an engine. Nothing asked of the engine or of a container may write.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformService } from "@/lib/deploy/platform-import/plan";

type Raw = Record<string, unknown>;
const IMAGE = `sha256:${"a1".repeat(32)}`;
const machine = {
    rows: [] as { id: string; name: string; composeProject: string | null; composeService: string | null }[],
    whole: {} as Record<string, Raw>,
    image: null as Raw | null,
    folders: [] as string[],
    files: {} as Record<string, string>,
    databases: "",
    ran: [] as string[][]
};
const driver = {
    listContainers: async () => machine.rows,
    inspectWhole: async (id: string) => {
        if (!machine.whole[id]) throw new Error("gone");
        return machine.whole[id];
    },
    imageWhole: async () => machine.image,
    dispose: async () => undefined
};
const ports = {
    runIn: async (_container: string, argv: string[]) => {
        machine.ran.push(argv);
        if (argv[0] === "find") {
            const known = argv.at(-1) === "d" ? machine.folders : Object.keys(machine.files);
            return { code: 0, output: argv.filter((path) => known.includes(path)).join("\n") };
        }
        return argv.includes("psql") ? { code: 0, output: machine.databases } : { code: 127, output: "" };
    },
    readFile: async (_container: string, path: string) =>
        new Blob([machine.files[path] ?? ""]).stream() as ReadableStream<Uint8Array>,
    dispose: async () => undefined
};
const hostDockerDriver = vi.fn(async (_id: string, _owner: string) => driver);
vi.mock("@/lib/docker-service", () => ({ localDockerDriver: () => driver, hostDockerDriver }));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: async () => ports }));

const { readContainers } = await import("@/lib/deploy/platform-import/containers");

const add = (
    name: string,
    config: Raw = {},
    more: { project?: string; service?: string; mounts?: Raw[]; host?: Raw } = {}
) => {
    const id = `${name}-id`;
    const labels = {
        ...(more.project ? { "com.docker.compose.project": more.project } : {}),
        ...(more.service ? { "com.docker.compose.service": more.service } : {}),
        ...((config.Labels as Raw) ?? {})
    };
    machine.rows.push({ id, name, composeProject: more.project ?? null, composeService: more.service ?? null });
    machine.whole[id] = {
        Name: `/${name}`,
        Image: IMAGE,
        Config: { Image: "nginx:1", Env: [], ...config, Labels: labels },
        HostConfig: more.host ?? {},
        Mounts: more.mounts ?? [],
        NetworkSettings: { Networks: {} }
    };
};
const read = (serverId = "local", isAdmin = true) => readContainers(serverId, {}, { id: "me", isAdmin });
const only = async (): Promise<PlatformService> => {
    const service = (await read()).projects[0]?.environments[0]?.services[0];
    if (!service) throw new Error("no service");
    return service;
};

beforeEach(() => {
    Object.assign(machine, { rows: [], whole: {}, folders: [], files: {}, databases: "", ran: [] });
    machine.image = { Config: { Env: ["PATH=/bin"], Cmd: ["nginx"], Entrypoint: null }, RepoDigests: ["nginx@sha256:1"] };
    hostDockerDriver.mockClear();
});

describe("what runs on a server", () => {
    it("makes a project of each Compose project and one of the rest, and leaves Polaris out", async () => {
        add("shop-web-1", {}, { project: "shop", service: "web" });
        add("shop-web-2", {}, { project: "shop", service: "web" });
        add("lonely");
        add("polaris-web-1", {}, { project: "polaris", service: "web" });
        add("polaris-session-1");
        add("x-app-1", {}, { project: "polaris-1a2b3c4d", service: "app" });
        const plan = await read();
        expect(
            plan.projects.map((project) => [project.name, project.environments[0]?.services.map((one) => one.name)])
        ).toEqual([
            ["shop", ["web"]],
            ["Containers", ["lonely"]]
        ]);
    });

    it("keeps what was given to it and not what its image had", async () => {
        add("web", { Env: ["PATH=/bin", "TOKEN=a$b"], Cmd: ["nginx"] });
        const service = await only();
        expect(service.variables).toEqual([{ key: "TOKEN", value: "a$b", isSecret: true }]);
        expect(service.command).toBeNull();
    });

    it("takes a volume by its name, a folder through the container, and a small file whole", async () => {
        machine.folders = ["/data"];
        machine.files = { "/etc/app.conf": "listen 80" };
        add("web", {}, {
            mounts: [
                { Type: "volume", Name: "shop_media", Destination: "/media/" },
                { Type: "bind", Source: "/srv/shop/data", Destination: "/data" },
                { Type: "bind", Source: "/srv/shop/app.conf", Destination: "/etc/app.conf" },
                { Type: "bind", Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock" }
            ]
        });
        const service = await only();
        expect(service.held).toEqual({ container: "web", volumes: { "/media": "shop_media", "/data": null } });
        expect(service.volumes.map((volume) => volume.mountPath)).toEqual(["/media", "/data"]);
        expect(service.files).toEqual([{ path: "/etc/app.conf", content: "listen 80" }]);
        expect(service.notes).toEqual([{ code: "hostPath", path: "/var/run/docker.sock" }]);
    });

    it("says what it had that is not carried over", async () => {
        add("web", {}, { host: { Privileged: true, NetworkMode: "host" } });
        expect((await only()).notes).toEqual([{ code: "ignored", fields: "network_mode, privileged" }]);
    });

    it("leaves an image built on that server, which nowhere else has", async () => {
        machine.image = { Config: {}, RepoDigests: [] };
        add("shop-api-1", { Image: "shop-api" }, { project: "shop", service: "api" });
        expect((await read()).projects[0]?.environments[0]?.left).toEqual([
            { name: "api", reason: "builtThere", detail: "" }
        ]);
    });

    it("reads a database out of its container, and names the others in it", async () => {
        machine.databases = "postgres\nshop\nreports\n";
        machine.files = { "/run/secrets/db": "from-file\n" };
        add(
            "shop-db-1",
            {
                Image: "postgres:latest",
                Env: ["PG_MAJOR=16", "POSTGRES_USER=shop", "POSTGRES_PASSWORD_FILE=/run/secrets/db"]
            },
            { project: "shop", service: "db" }
        );
        const database = (await read()).projects[0]?.environments[0]?.databases[0];
        expect(database).toMatchObject({
            name: "db",
            engine: "postgres",
            version: "16",
            password: "from-file",
            others: ["reports"],
            held: { container: "shop-db-1", database: "shop", username: "shop", password: "from-file" }
        });
        expect(database?.aliases).toContain("db");
    });

    it("runs nothing inside a container but reads", async () => {
        machine.databases = "shop";
        machine.folders = ["/data"];
        add("db", { Image: "postgres:16", Env: ["POSTGRES_PASSWORD=x"] }, {
            mounts: [{ Type: "bind", Source: "/srv/x", Destination: "/data" }]
        });
        await read();
        for (const argv of machine.ran)
            expect(argv[0] === "find" || argv.at(-1)?.startsWith("SELECT ")).toBe(true);
    });
});

describe("whose server it is", () => {
    it("opens this machine to an administrator only", async () => {
        add("web");
        await expect(read("local", false)).rejects.toMatchObject({ code: "serverOwner" });
    });

    it("opens another server as the person asking, and says when it does not answer", async () => {
        add("web");
        await read("server-1", false);
        expect(hostDockerDriver).toHaveBeenCalledWith("server-1", "me");
        const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
        hostDockerDriver.mockRejectedValueOnce(new Error("Host not found"));
        await expect(read("server-2", false)).rejects.toMatchObject({ code: "serverSilent" });
        said.mockRestore();
    });
});
