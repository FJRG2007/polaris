/**
 * A Compose file read as services of Polaris's own: what each one keeps, what it
 * is told will be different, and what cannot be created at all.
 */

import { describe, expect, it } from "vitest";
import { stackFilesIn } from "@/lib/github-service";
import {
    interpolate,
    reaches,
    readStack,
    repositoryPath,
    splitCommand,
    StackFileError,
    startOrder,
    type StackInput
} from "@/lib/deploy/stack-file";

const FILE = `
x-common: &common
  restart: unless-stopped
  environment: &env
    TZ: Europe/Madrid
services:
  api:
    <<: *common
    build:
      context: ./api
      target: prod
      args: { NODE_ENV: production }
    command: node server.js --name "my api"
    ports: ["127.0.0.1:9229:9229", "8080:3000"]
    env_file: [./api/.env.shared]
    environment:
      <<: *env
      DATABASE_URL: postgres://app:\${DB_PASSWORD}@db:5432/app
      LEVEL: \${LEVEL:-info}
      PRICE: $$5
    depends_on: { db: { condition: service_healthy }, migrate: { condition: service_completed_successfully } }
    volumes: ["uploads:/app/uploads", "./api/nginx.conf:/etc/nginx/nginx.conf:ro", "/var/run/docker.sock:/var/run/docker.sock"]
    deploy: { replicas: 3, resources: { limits: { cpus: "0.5", memory: 512M } } }
    privileged: true
  migrate:
    build: ./api
    restart: "no"
    volumes: ["uploads:/data"]
  my_db:
    image: postgres:16
    ports: ["5432:5432"]
  db:
    image: postgres:\${PG:-16}
    environment: ["POSTGRES_PASSWORD=\${DB_PASSWORD}", "PGDATA"]
    volumes: ["./data:/var/lib/postgresql/data"]
    healthcheck: { test: pg_isready, interval: 1m30s, retries: 5, start_period: 500ms }
    profiles: [tools]
`;
const input = (change: Partial<StackInput> = {}): StackInput => ({
    text: FILE,
    directory: "",
    files: new Map([
        ["api/.env.shared", 'SHARED="a\\nb"\nLEVEL=debug'],
        ["api/nginx.conf", "events {}"]
    ]),
    ...change
});
const service = (key: string, change: Partial<StackInput> = {}) => {
    const found = readStack(input(change)).services.find((one) => one.key === key);
    if (!found) throw new Error(key);
    return found;
};

describe("reading a Compose file", () => {
    it("asks for what it leaves open, once, and uses what it is given", () => {
        expect(readStack(input()).needs).toEqual([
            { key: "DB_PASSWORD", secret: true },
            { key: "PGDATA", secret: false }
        ]);
        const values = { DB_PASSWORD: "s3cret", PGDATA: "/x" };
        expect(readStack(input({ values })).needs).toEqual([]);
        const api = service("api", { values });
        expect(api.variables).toContainEqual({
            key: "DATABASE_URL",
            value: "postgres://app:s3cret@db:5432/app",
            isSecret: true
        });
        expect(Object.fromEntries(api.variables.map((one) => [one.key, one.value]))).toMatchObject({
            TZ: "Europe/Madrid",
            SHARED: "a\nb",
            LEVEL: "info",
            PRICE: "$5"
        });
    });

    it("takes a value from the .env beside it, and an own one over that", () => {
        const files = new Map([[".env", "DB_PASSWORD=fromfile\nPGDATA=/y"]]);
        const url = (values?: Record<string, string>) =>
            service("api", { files, values }).variables.find((one) => one.key === "DATABASE_URL")?.value;
        expect(readStack(input({ files })).needs).toEqual([]);
        expect(url()).toContain(":fromfile@");
        expect(url({ DB_PASSWORD: "mine" })).toContain(":mine@");
    });

    it("carries how a service is built, run and limited", () => {
        expect(service("api")).toMatchObject({
            problem: null,
            build: { directory: "api", dockerfile: "Dockerfile", target: "prod", args: { NODE_ENV: "production" } },
            command: ["node", "server.js", "--name", "my api"],
            port: 3000,
            web: true,
            replicas: 3,
            cpuLimit: 0.5,
            memoryLimitMb: 512,
            restart: { policy: "always" },
            after: ["db", "migrate"],
            files: [{ path: "/etc/nginx/nginx.conf", content: "events {}" }],
            volumes: [{ name: "api-uploads", mountPath: "/app/uploads" }]
        });
        expect(service("db").healthcheck).toEqual({
            test: ["CMD-SHELL", "pg_isready"],
            intervalSeconds: 90,
            retries: 5,
            startPeriodSeconds: 1
        });
        expect(service("migrate").restart.policy).toBe("never");
    });

    it("says what will not be the same, beside each service", () => {
        expect(service("api").notes).toEqual([
            { code: "hostPath", path: "/var/run/docker.sock" },
            { code: "ports", ports: "9229" },
            { code: "ignored", fields: "privileged" },
            { code: "sharedVolume", volume: "uploads" }
        ]);
        expect(service("migrate").notes).toContainEqual({ code: "runsOnce" });
        expect(service("db")).toMatchObject({
            optional: true,
            notes: [{ code: "folder", path: "./data", target: "/var/lib/postgresql/data" }]
        });
        expect(service("my_db").notes).toEqual([{ code: "renamed", name: "my-db" }]);
        expect(service("api", { files: new Map() }).notes).toEqual(
            expect.arrayContaining([
                { code: "fileMissing", path: "./api/nginx.conf" },
                { code: "fileMissing", path: "./api/.env.shared" }
            ])
        );
    });

    it("never offers a database's port as an address", () => {
        expect(service("my_db")).toMatchObject({ port: 5432, web: false });
    });

    it("names the files it needs from the repository, never one outside it", () => {
        expect(readStack(input()).reads.sort()).toEqual([".env", "api/.env.shared", "api/nginx.conf", "data"]);
        const text = 'services: { a: { image: x, env_file: ../../etc/passwd, volumes: ["../../k:/k"] } }';
        expect(readStack({ text, directory: "deploy" }).reads).toEqual(["deploy/.env"]);
        expect(repositoryPath("deploy/one", "../two/./f")).toBe("deploy/two/f");
        expect(repositoryPath("deploy", "../../f")).toBeNull();
    });

    it("says why a service cannot be created", () => {
        const problem = (text: string, directory: string | null = "") =>
            readStack({ text: `services: { "a": ${text} }`, directory }).services[0]?.problem;
        expect(problem("{ command: x }")).toBe("noSource");
        expect(problem("{ build: ../up }")).toBe("context");
        expect(problem("{ build: https://example.com/x.git }")).toBe("context");
        expect(problem("{ build: . }", null)).toBe("needsRepository");
        expect(problem('{ image: x, command: [sh, -c, "a\\nb"] }')).toBe("command");
        expect(readStack({ text: "services: { '12': { image: x } }", directory: null }).services[0]?.problem).toBe(
            "name"
        );
    });

    it("refuses what is not one", () => {
        const reason = (text: string) => {
            try {
                readStack({ text, directory: null });
            } catch (error) {
                return error instanceof StackFileError ? error.reason : error;
            }
        };
        expect(reason("a: [")).toBe("yaml");
        expect(reason("just text")).toBe("yaml");
        expect(reason("name: x")).toBe("other");
        expect(reason("services: {}")).toBe("empty");
        expect(reason(`services: { a: { image: "${"x".repeat(300_000)}" } }`)).toBe("large");
        // Aliases that multiply themselves are refused rather than expanded.
        const bomb = Array.from({ length: 9 }, (_, at) =>
            at === 0 ? "a0: &a0 [x,x,x,x,x,x,x,x,x]" : `a${at}: &a${at} [${Array(9).fill(`*a${at - 1}`).join(",")}]`
        ).join("\n");
        expect(reason(`${bomb}\nservices: { a: { image: x } }`)).toBe("yaml");
    });
});

describe("the small readers", () => {
    it("fill in a value the way the tool does", () => {
        const known: Record<string, string> = { A: "a", EMPTY: "" };
        const asked: string[] = [];
        const fill = (text: string) =>
            interpolate(text, (name, required) => {
                if (required && !(name in known)) asked.push(name);
                return known[name] ?? null;
            });
        expect(fill("$A-${A}")).toBe("a-a");
        expect(fill("${EMPTY:-d}|${EMPTY-d}|${NO:-${A}x}")).toBe("d||ax");
        expect(fill("${A:+yes}|${NO:+yes}")).toBe("yes|");
        expect(fill("$$A $5 ${")).toBe("$A $5 ${");
        expect(asked).toEqual([]);
        fill("${MUST:?say it} $BARE");
        expect(asked).toEqual(["MUST", "BARE"]);
    });

    it("split a command like a shell", () => {
        expect(splitCommand(`sh -c 'a "b"' "c \\" d" e\\ f ""`)).toEqual(["sh", "-c", 'a "b"', 'c " d', "e f", ""]);
    });

    it("start each group after what it needs, and survive a circle", () => {
        const order = (services: { key: string; after: string[] }[]) =>
            startOrder(services).map((group) => group.map((one) => one.key));
        expect(
            order([
                { key: "web", after: ["api"] },
                { key: "api", after: ["db"] },
                { key: "db", after: [] },
                { key: "mail", after: [] }
            ])
        ).toEqual([["db", "mail"], ["api"], ["web"]]);
        expect(order([{ key: "a", after: ["b"] }, { key: "b", after: ["a"] }])).toEqual([["a", "b"]]);
    });

    it("know who calls whom by name", () => {
        const { services } = readStack(input({ values: { DB_PASSWORD: "x", PGDATA: "y" } }));
        const api = services.find((one) => one.key === "api");
        expect(reaches(api as never, services)).toEqual(["migrate", "db"]);
    });

    it("find the file closest to the top", () => {
        expect(
            stackFilesIn(["a/b/compose.yml", "docker-compose.yml", "node_modules/x/compose.yml", "compose.yaml", "x.yml"])
        ).toEqual(["compose.yaml", "docker-compose.yml", "a/b/compose.yml"]);
    });
});
