/**
 * Each platform's own answers, read into services and databases. What stands in
 * is the network: every reader asks for its real paths, and gets JSON shaped as
 * that platform documents it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Asked {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly body: unknown;
}
let answers: Record<string, unknown> = {};
let asked: Asked[] = [];
let failure: Error | null = null;

vi.mock("@/lib/safe-fetch", async (original) => ({
    ...(await original<typeof import("@/lib/safe-fetch")>()),
    configuredRequest: async (url: string, init: RequestInit) => {
        if (failure) throw failure;
        asked.push({
            url,
            headers: init.headers as Record<string, string>,
            body: init.body ? JSON.parse(String(init.body)) : undefined
        });
        const at = new URL(url);
        const found = answers[`${at.pathname}${at.search}`] ?? answers[at.pathname];
        if (typeof found === "number") return new Response("no", { status: found });
        return found === undefined
            ? new Response("no", { status: 404 })
            : new Response(typeof found === "string" ? found : JSON.stringify(found));
    }
}));

const { readKamal } = await import("@/lib/deploy/platform-import/kamal");
const { readCoolify } = await import("@/lib/deploy/platform-import/coolify");
const { readDokploy } = await import("@/lib/deploy/platform-import/dokploy");
const { readCaprover } = await import("@/lib/deploy/platform-import/caprover");
const { readPortainer } = await import("@/lib/deploy/platform-import/portainer");
const { readKubernetes } = await import("@/lib/deploy/platform-import/kubernetes");

const BASE = "https://panel.example.com";
const reach = { allowPrivate: false };
const variables = (service: { variables: readonly { key: string; value: string }[] } | undefined) =>
    Object.fromEntries((service?.variables ?? []).map((entry) => [entry.key, entry.value]));

beforeEach(() => {
    answers = {};
    asked = [];
    failure = null;
});

describe("Coolify", () => {
    const app = {
        uuid: "appuuid",
        name: "Shop Web",
        environment_id: 7,
        git_repository: "acme/shop",
        git_branch: "main",
        build_pack: "nixpacks",
        base_directory: "/web",
        ports_exposes: "3000",
        fqdn: "https://shop.example.com,http://appuuid.203.0.113.9.sslip.io",
        limits_memory: "512m",
        limits_cpus: "0"
    };
    const env = (key: string, value: string | null, more = {}) => ({ key, value, real_value: value, ...more });

    beforeEach(() => {
        answers = {
            "/api/v1/projects": [{ uuid: "p1", name: "Shop" }],
            "/api/v1/projects/p1": { environments: [{ id: 7, name: "production" }] },
            "/api/v1/applications": [
                app,
                { uuid: "imguuid", name: "cache-ui", environment_id: 7, build_pack: "dockerimage", docker_registry_image_name: "ghcr.io/acme/ui", docker_registry_image_tag: "2.1" }
            ],
            "/api/v1/services": [
                {
                    uuid: "svcuuid",
                    name: "analytics",
                    environment_id: 7,
                    docker_compose_raw: "services:\n  web:\n    image: acme/analytics:1\n    environment:\n      - SECRET=${SERVICE_PASSWORD_WEB}\n      - DB=clicks:8123\n  clicks:\n    image: clickhouse/clickhouse-server:24\n",
                    applications: [{ name: "web", fqdn: "https://stats.example.com" }]
                }
            ],
            "/api/v1/databases": [
                {
                    uuid: "dbuuid",
                    name: "postgresql-db",
                    environment_id: 7,
                    database_type: "standalone-postgresql",
                    image: "postgres:16-alpine",
                    is_public: true,
                    internal_db_url: "postgres://shop:s3cret%2Fpass@dbuuid:5432/shop",
                    external_db_url: "postgres://shop:s3cret%2Fpass@203.0.113.9:5433/shop"
                },
                { uuid: "x", name: "wide", environment_id: 7, database_type: "standalone-clickhouse" }
            ],
            "/api/v1/applications/appuuid/envs": [
                env("DATABASE_URL", "postgres://shop:s3cret%2Fpass@dbuuid:5432/shop"),
                env("PRICE", "$5 {ok}"),
                env("SHARED", "{{team.TOKEN}}", { real_value: "'abc'" }),
                env("PRICE", "preview", { is_preview: true })
            ],
            "/api/v1/applications/imguuid/envs": [],
            "/api/v1/services/svcuuid/envs": [env("SERVICE_PASSWORD_WEB", "generated")]
        };
    });

    it("brings applications, whole services and databases with where their data is", async () => {
        const plan = await readCoolify(BASE, "key", {}, reach);
        expect(asked.every((one) => one.headers.Authorization === "Bearer key")).toBe(true);
        const [environment] = plan.projects[0]!.environments;
        const by = Object.fromEntries(environment!.services.map((entry) => [entry.name, entry]));
        expect(Object.keys(by).sort()).toEqual(["cache-ui", "clicks", "shop-web", "web"]);
        expect(by["shop-web"]).toMatchObject({
            code: { url: "https://github.com/acme/shop", branch: "main", directory: "web", dockerfile: null },
            image: null,
            port: 3000,
            memoryLimitMb: 512,
            cpuLimit: null,
            domains: ["shop.example.com"],
            problem: null
        });
        expect(variables(by["shop-web"])).toMatchObject({ PRICE: "$5 {ok}", SHARED: "abc" });
        expect(by["cache-ui"]?.image).toBe("ghcr.io/acme/ui:2.1");
        expect(variables(by.web)).toEqual({ SECRET: "generated", DB: "clicks:8123" });
        expect(by.web?.domains).toEqual(["stats.example.com"]);
        expect(environment!.databases).toEqual([
            expect.objectContaining({
                engine: "postgres",
                version: "16",
                username: "shop",
                password: "s3cret/pass",
                database: "shop",
                aliases: ["dbuuid"],
                url: "postgres://shop:s3cret%2Fpass@203.0.113.9:5433/shop"
            })
        ]);
        expect(environment!.left).toEqual([{ name: "wide", reason: "engine", detail: "standalone-clickhouse" }]);
        expect(plan.valuesHidden).toBe(false);
    });

    it("says so when the key may not read what the variables hold", async () => {
        answers["/api/v1/applications/appuuid/envs"] = [{ key: "DATABASE_URL" }];
        const plan = await readCoolify(BASE, "key", {}, reach);
        expect(plan.valuesHidden).toBe(true);
        expect(variables(plan.projects[0]!.environments[0]!.services.find((one) => one.name === "shop-web"))).toEqual({});
    });

    it("tells a wrong key from a server that is something else", async () => {
        answers["/api/v1/projects"] = 401;
        await expect(readCoolify(BASE, "key", {}, reach)).rejects.toMatchObject({ code: "unauthorized" });
        answers["/api/v1/projects"] = "<html>";
        await expect(readCoolify(BASE, "key", {}, reach)).rejects.toMatchObject({ code: "otherServer" });
        failure = Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" })
        });
        await expect(readCoolify(BASE, "key", {}, reach)).rejects.toMatchObject({ code: "certificate" });
    });
});

describe("Dokploy", () => {
    it("reads each thing in full, with shared values filled in", async () => {
        answers = {
            "/api/project.all": [
                {
                    projectId: "p",
                    name: "Lab",
                    environments: [
                        {
                            environmentId: "e",
                            name: "production",
                            applications: [{ applicationId: "a" }, { applicationId: "b" }],
                            postgres: [{ postgresId: "d" }],
                            compose: [{ composeId: "c" }]
                        }
                    ]
                }
            ],
            "/api/application.one?applicationId=a": {
                name: "shop",
                appName: "shop-x1",
                sourceType: "gitlab",
                gitlabPathNamespace: "acme/team/shop",
                gitlabBranch: "prod",
                gitlab: { gitlabUrl: "https://git.example.com" },
                gitlabBuildPath: "/",
                buildType: "dockerfile",
                dockerfile: "docker/Dockerfile",
                env: "HOST=${{project.DB_HOST}}\nNAME=${{environment.STAGE}}-${{SELF}}\nSELF=me",
                environment: { env: "STAGE=${{project.STAGE}}", project: { env: "DB_HOST=lab-db-1\nSTAGE=live" } },
                memoryLimit: "268435456",
                cpuLimit: "1500000000",
                replicas: 3,
                domains: [{ host: "shop.example.com", port: 8080 }],
                mounts: [
                    { type: "volume", volumeName: "uploads", mountPath: "/data" },
                    { type: "file", mountPath: "/etc/app.conf", content: "a=$b" }
                ]
            },
            "/api/application.one?applicationId=b": { name: "dropped", sourceType: "drop" },
            "/api/postgres.one?postgresId=d": {
                name: "lab-db",
                appName: "lab-db-1",
                databaseName: "labdb",
                databaseUser: "lab",
                databasePassword: "p w",
                dockerImage: "postgres:15",
                externalPort: 6000
            },
            "/api/compose.one?composeId=c": {
                name: "stack",
                appName: "stack-q",
                sourceType: "raw",
                composeFile: "services:\n  web:\n    image: nginx:1\n    ports: ['80']\n",
                domains: [{ host: "s.example.com", serviceName: "web" }]
            }
        };
        const plan = await readDokploy(BASE, "k", {}, reach);
        expect(asked[0]?.headers["x-api-key"]).toBe("k");
        const environment = plan.projects[0]!.environments[0]!;
        const shop = environment.services.find((entry) => entry.name === "shop")!;
        expect(shop).toMatchObject({
            code: { url: "https://git.example.com/acme/team/shop", branch: "prod", directory: "", dockerfile: "docker/Dockerfile" },
            port: 8080,
            cpuLimit: 1.5,
            memoryLimitMb: 256,
            replicas: 3,
            volumes: [{ name: "shop-uploads", mountPath: "/data" }],
            files: [{ path: "/etc/app.conf", content: "a=$b" }]
        });
        expect(variables(shop)).toEqual({ HOST: "lab-db-1", NAME: "live-me", SELF: "me" });
        expect(environment.databases[0]).toMatchObject({
            url: "postgresql://lab:p%20w@panel.example.com:6000/labdb",
            aliases: ["lab-db-1"]
        });
        expect(environment.services.find((entry) => entry.name === "web")?.domains).toEqual(["s.example.com"]);
        expect(environment.left).toEqual([{ name: "dropped", reason: "builtThere", detail: "" }]);
    });
});

describe("CapRover", () => {
    it("signs in, tells databases from apps, and leaves what it built itself", async () => {
        answers = {
            "/api/v2/login": { status: 100, data: { token: "t" } },
            "/api/v2/user/apps/appDefinitions": {
                status: 100,
                data: {
                    appDefinitions: [
                        {
                            appName: "lab-db",
                            notExposeAsWebApp: true,
                            envVars: [
                                { key: "POSTGRES_USER", value: "lab" },
                                { key: "POSTGRES_PASSWORD", value: "pw" },
                                { key: "POSTGRES_DB", value: "labdb" }
                            ],
                            ports: [{ hostPort: 5432, containerPort: 5432 }],
                            volumes: [{ containerPath: "/var/lib/postgresql/data", volumeName: "x" }],
                            deployedVersion: 1,
                            versions: [{ version: 0 }, { version: 1, deployedImageName: "postgres:16-alpine" }]
                        },
                        {
                            appName: "shop",
                            containerHttpPort: 3000,
                            envVars: [{ key: "DB", value: "srv-captain--lab-db" }],
                            customDomain: [{ publicDomain: "shop.example.com" }],
                            deployedVersion: 2,
                            versions: [{ version: 2, deployedImageName: "img-captain-shop:2" }],
                            appPushWebhook: { repoInfo: { repo: "github.com/acme/shop", branch: "main" } }
                        },
                        {
                            appName: "local",
                            deployedVersion: 1,
                            versions: [{ version: 1, deployedImageName: "img-captain-local:1" }]
                        }
                    ]
                }
            }
        };
        const plan = await readCaprover(BASE, { password: "pw ", code: "" }, {}, reach);
        expect(asked[0]?.body).toEqual({ password: "pw " });
        expect(asked[1]?.headers["x-captain-auth"]).toBe("t");
        const environment = plan.projects[0]!.environments[0]!;
        expect(environment.databases[0]).toMatchObject({
            engine: "postgres",
            username: "lab",
            database: "labdb",
            url: "postgresql://lab:pw@panel.example.com:5432/labdb"
        });
        expect(environment.services.map((entry) => [entry.name, entry.code?.url, entry.port])).toEqual([
            ["shop", "https://github.com/acme/shop", 3000]
        ]);
        expect(environment.left[0]).toMatchObject({ name: "local", reason: "builtThere" });
    });

    it("reads its refusals, which come with a 200", async () => {
        answers = { "/api/v2/login": { status: 1105, data: {} } };
        await expect(readCaprover(BASE, { password: "x", code: "" }, {}, reach)).rejects.toMatchObject({ code: "unauthorized" });
        answers = { "/api/v2/login": { status: 1114, data: {} } };
        await expect(readCaprover(BASE, { password: "x", code: "" }, {}, reach)).rejects.toMatchObject({ code: "codeNeeded" });
    });
});

describe("Portainer", () => {
    it("brings stacks by their file and loose containers without what their image says", async () => {
        const docker = "/api/endpoints/2/docker";
        answers = {
            "/api/endpoints": [{ Id: 2, Name: "local", Status: 1, URL: "unix:///var/run/docker.sock" }],
            "/api/stacks": [{ Id: 9, Name: "blog", Type: 2, EndpointId: 2, Env: [{ name: "TAG", value: "6" }] }],
            "/api/stacks/9/file": {
                StackFileContent:
                    "services:\n  app:\n    image: wordpress:${TAG}\n    labels:\n      - traefik.http.routers.b.rule=Host(`blog.example.com`)\n  db:\n    image: mysql:8\n    environment: { MYSQL_DATABASE: wp, MYSQL_USER: wp, MYSQL_PASSWORD: secret }\n"
            },
            [`${docker}/containers/json?all=1`]: [
                { Id: "c1".padEnd(64, "0"), Image: "nginx:1", Labels: {} },
                { Id: "c2", Image: "x", Labels: { "com.docker.compose.project": "blog" } },
                { Id: "c3", Image: "portainer/portainer-ce:2", Labels: {} }
            ],
            [`${docker}/containers/${"c1".padEnd(64, "0")}/json`]: {
                Name: "/proxy",
                Config: { Image: "nginx:1", Env: ["PATH=/bin", "MODE=a=b"], Cmd: ["nginx"], Entrypoint: ["/start"], ExposedPorts: { "80/tcp": {} } },
                HostConfig: { PortBindings: { "80/tcp": [{ HostIp: "", HostPort: "8080" }] }, RestartPolicy: { Name: "always" }, Memory: 134217728 },
                Mounts: [{ Type: "volume", Name: "site", Destination: "/www" }]
            },
            [`${docker}/images/nginx%3A1/json`]: { Config: { Env: ["PATH=/bin"], Cmd: ["nginx"], Entrypoint: ["/start"] } }
        };
        const plan = await readPortainer(BASE, "k", {}, reach);
        const [blog, local] = plan.projects;
        expect(blog?.environments[0]?.services[0]).toMatchObject({ name: "app", image: "wordpress:6", domains: ["blog.example.com"] });
        expect(blog?.environments[0]?.databases[0]).toMatchObject({ engine: "mysql", username: "wp", groupAliases: ["db"] });
        expect(local?.environments[0]?.services).toHaveLength(1);
        const proxy = local!.environments[0]!.services[0]!;
        expect(proxy).toMatchObject({ name: "proxy", port: 80, web: true, command: null, entrypoint: null, memoryLimitMb: 128 });
        expect(variables(proxy)).toEqual({ MODE: "a=b" });
    });
});

describe("Kubernetes", () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const file = (user: string) =>
        `apiVersion: v1\ncurrent-context: c\nclusters: [{name: home, cluster: {server: 'https://k.example.com:6443', certificate-authority-data: ${b64("CA")}}}]\ncontexts: [{name: c, context: {cluster: home, user: u}}]\nusers: [{name: u, user: ${user}}]\n`;

    it("fills settings and secrets in, and knows a service by its names there", async () => {
        const meta = (name: string) => ({ name, namespace: "shop" });
        answers = {
            "/apis/apps/v1/deployments": {
                items: [
                    {
                        metadata: meta("api"),
                        spec: {
                            replicas: 2,
                            template: {
                                metadata: { labels: { app: "api" } },
                                spec: {
                                    containers: [
                                        {
                                            name: "api",
                                            image: "acme/api:3",
                                            command: ["serve"],
                                            args: ["--url=$(BASE)"],
                                            env: [
                                                { name: "BASE", value: "http://api" },
                                                { name: "PASSWORD", valueFrom: { secretKeyRef: { name: "s", key: "pw" } } }
                                            ],
                                            envFrom: [{ configMapRef: { name: "c" }, prefix: "C_" }],
                                            ports: [{ name: "http", containerPort: 8080 }],
                                            volumeMounts: [{ name: "conf", mountPath: "/etc/api" }],
                                            resources: { limits: { cpu: "500m", memory: "256Mi" } }
                                        }
                                    ],
                                    volumes: [{ name: "conf", configMap: { name: "c", items: [{ key: "file", path: "api.ini" }] } }]
                                }
                            }
                        }
                    },
                    { metadata: { name: "dns", namespace: "kube-system" }, spec: { template: { spec: { containers: [] } } } }
                ]
            },
            "/apis/apps/v1/statefulsets": { items: [] },
            "/api/v1/services": {
                items: [{ metadata: meta("api"), spec: { selector: { app: "api" }, ports: [{ port: 80, targetPort: "http" }] } }]
            },
            "/apis/networking.k8s.io/v1/ingresses": {
                items: [{ metadata: meta("i"), spec: { rules: [{ host: "api.example.com", http: { paths: [{ backend: { service: { name: "api" } } }] } }] } }]
            },
            "/api/v1/configmaps": { items: [{ metadata: meta("c"), data: { MODE: "live", file: "x=1" } }] },
            "/api/v1/secrets": { items: [{ metadata: meta("s"), data: { pw: b64("hush") } }] },
            "/apis/batch/v1/cronjobs": { items: [{ metadata: meta("nightly") }] }
        };
        const plan = await readKubernetes(file("{token: abc}"), {}, reach);
        expect(asked[0]?.headers.Authorization).toBe("Bearer abc");
        expect(plan.projects.map((project) => project.name)).toEqual(["shop"]);
        const environment = plan.projects[0]!.environments[0]!;
        expect(environment.services[0]).toMatchObject({
            name: "api",
            entrypoint: ["serve"],
            command: ["--url=http://api"],
            port: 8080,
            portMap: { 80: 8080 },
            groupAliases: ["api", "api.shop", "api.shop.svc", "api.shop.svc.cluster.local"],
            domains: ["api.example.com"],
            cpuLimit: 0.5,
            memoryLimitMb: 256,
            replicas: 2,
            files: [{ path: "/etc/api/api.ini", content: "x=1" }]
        });
        expect(variables(environment.services[0])).toMatchObject({ PASSWORD: "hush", C_MODE: "live" });
        expect(environment.left).toEqual([{ name: "nightly", reason: "job", detail: "" }]);
        expect(plan.valuesHidden).toBe(false);
    });

    it("refuses a file that signs in by running something, or that names files elsewhere", async () => {
        const read = (user: string) => readKubernetes(file(user), {}, reach);
        await expect(read("{exec: {command: aws}}")).rejects.toMatchObject({ code: "clusterProgram" });
        await expect(read("{client-certificate: /home/me/cert}")).rejects.toMatchObject({ code: "clusterFile" });
        await expect(readKubernetes("nothing: here", {}, reach)).rejects.toMatchObject({ code: "clusterFile" });
        expect(asked).toEqual([]);
    });
});

describe("Kamal", () => {
    const repository = { url: "https://github.com/acme/shop", branch: "main" };
    const text = `service: shop
image: acme/shop
servers:
  web: [192.0.2.1]
  job: { hosts: [192.0.2.1], cmd: bin/jobs --all }
proxy: { host: shop.example.com, app_port: 3000 }
env:
  clear: { DB_HOST: shop-db, REGION: <%= ENV["REGION"] %> }
  secret: [RAILS_MASTER_KEY]
accessories:
  db:
    image: mysql:8.0
    port: "127.0.0.1:3306:3306"
    env: { clear: { MYSQL_DATABASE: shop }, secret: [MYSQL_ROOT_PASSWORD] }
    directories: ["data:/var/lib/mysql"]
`;
    it("makes a service per role and asks for what is only named", () => {
        const empty = readKamal(text, repository, {});
        expect(empty.needs.map((need) => need.key).sort()).toEqual(["MYSQL_ROOT_PASSWORD", "RAILS_MASTER_KEY", "REGION"]);
        const plan = readKamal(text, repository, { RAILS_MASTER_KEY: "k$1", MYSQL_ROOT_PASSWORD: "root", REGION: "eu" });
        expect(plan.needs).toEqual([]);
        const environment = plan.projects[0]!.environments[0]!;
        const [web, job] = environment.services;
        expect(web).toMatchObject({ name: "shop", port: 3000, domains: ["shop.example.com"], code: { dockerfile: "Dockerfile" } });
        expect(job).toMatchObject({ name: "shop-job", command: ["bin/jobs", "--all"], domains: [] });
        expect(variables(web)).toEqual({ DB_HOST: "shop-db", REGION: "eu", RAILS_MASTER_KEY: "k$1" });
        expect(environment.databases[0]).toMatchObject({
            engine: "mysql",
            version: "8.0",
            username: "root",
            password: "root",
            aliases: ["shop-db"]
        });
    });

    it("does not run Ruby", () => {
        expect(() => readKamal("service: <%= `id` %>", repository, {})).toThrow("configFile");
    });
});
