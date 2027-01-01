import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { parseRepoFile, requestCommand, settingsIn, writeRepoFile } from "@/lib/deploy/repo-file";

const FULL = `
build:
  install: npm ci
  command: npm run build
  start: node dist/server.js
  output: dist
deploy:
  before: npm run migrate
  health: /healthz
jobs:
  - name: Clean up
    schedule: "0 3 * * *"
    timezone: Europe/Madrid
    run: npm run clean
    timeout: 120
    attempts: 3
  - name: Refresh
    schedule: "@hourly"
    path: /api/refresh?full=1
`;

describe("reading polaris.yaml", () => {
    it("reads commands, the release steps and the jobs", () => {
        const file = parseRepoFile(FULL, 8080);
        expect(file.build).toEqual({
            install: "npm ci",
            command: "npm run build",
            start: "node dist/server.js",
            output: "dist"
        });
        expect(file.before).toBe("npm run migrate");
        expect(file.health).toBe("/healthz");
        expect(file.jobs?.[0]).toMatchObject({
            command: "npm run clean",
            timeoutSeconds: 120,
            maxAttempts: 3,
            timezone: "Europe/Madrid"
        });
        expect(file.jobs?.[1]?.command).toContain("http://127.0.0.1:8080/api/refresh?full=1");
        expect(settingsIn(file)).toContain("jobs");
    });

    it("tells no jobs from an empty list of them", () => {
        expect(parseRepoFile("", 80).jobs).toBeNull();
        expect(parseRepoFile("jobs: []", 80).jobs).toEqual([]);
    });

    it.each([
        ["build:\n  comand: x", "comand"],
        ["jobs:\n  - name: A\n    schedule: nope\n    run: x", "jobs.0.schedule"],
        ["jobs:\n  - name: A\n    schedule: '@daily'", "either run or path"],
        [
            "jobs:\n  - {name: A, schedule: '@daily', run: x}\n  - {name: A, schedule: '@daily', run: y}",
            "twice"
        ],
        ["build:\n  output: ../../etc", "inside the repository"],
        ["build:\n  dockerfile: /etc/passwd", "inside the repository"],
        ["jobs:\n  - {name: A, schedule: '@daily', path: \"/x';id;'\"}", "jobs.0.path"],
        ["jobs:\n  - {name: A, schedule: '@daily', path: '/$(id)'}", "jobs.0.path"],
        ["a: &a [1]\nb: [*a, *a]", "not valid YAML"],
        ["build: [", "not valid YAML"],
        ["- a", "polaris.yaml"]
    ])("refuses %j saying where", (text, said) => {
        expect(() => parseRepoFile(text, 80)).toThrow(said);
    });

    it("writes what it reads back", () => {
        const file = parseRepoFile(FULL, 8080);
        const text = writeRepoFile({
            build: file.build,
            before: file.before ?? null,
            health: file.health,
            jobs: file.jobs ?? []
        });
        expect(text).toContain("path: /api/refresh?full=1");
        expect(parseRepoFile(text, 8080)).toEqual(file);
    });

    it("offers a working example for a service with nothing set", () => {
        const text = writeRepoFile({ build: {}, before: null, health: undefined, jobs: [] });
        expect(parseRepoFile(text, 80).jobs).toHaveLength(1);
    });
});

describe("a job that asks for a page", () => {
    it("is a script a shell accepts, and node reaches the page without curl or wget", async () => {
        const seen: (string | undefined)[] = [];
        const server = createServer((request, response) => {
            seen.push(request.url, request.headers.authorization);
            response.end("done");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as { port: number };
        const script = requestCommand("/api/refresh?full=1", port, 5);
        execFileSync("sh", ["-n", "-c", script], { windowsHide: true });
        const node = /node -e '([^']*)'/.exec(script)?.[1] ?? "";
        const { execFile } = await import("node:child_process");
        const out = await new Promise<string>((resolve, reject) =>
            execFile(
                process.execPath,
                ["-e", node],
                {
                    env: {
                        ...process.env,
                        U: `http://127.0.0.1:${port}/api/refresh?full=1`,
                        CRON_SECRET: "fixture-secret"
                    }
                },
                (error, stdout) => (error ? reject(error) : resolve(stdout))
            )
        );
        server.close();
        expect(out.trim()).toBe("done");
        expect(seen).toEqual(["/api/refresh?full=1", "Bearer fixture-secret"]);
    });
});
