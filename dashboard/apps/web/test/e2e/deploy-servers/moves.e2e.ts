/**
 * Services and a database on two real servers: added, set up, deployed again and moved
 * from one to the other while somebody keeps using them; and what somebody had already
 * running there by hand, brought in with its files and its data.
 *
 * The visitor asks the first server throughout, the way an old answer from DNS keeps
 * sending people there, and never retries: one refused request is a cut. Everything the
 * service said it had written has to be there at the end.
 */

import { join } from "node:path";
import { Readable } from "node:stream";
import { request } from "node:http";
import { prisma } from "@polaris/db";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as hosts from "@/lib/host-service";
import { getPorts } from "@/lib/deploy/runtime";
import * as deploys from "@/lib/deploy-service";
import * as core from "@polaris/core";
import * as crons from "@/lib/deploy/service-cron";
import { onServer } from "@/lib/deploy/server-space";
import * as scaling from "@/lib/deploy/scaling-service";
import { syncServerCopies } from "@/lib/deploy/server-copies";
import { syncServerTimetables } from "@/lib/deploy/server-timetable";
import { ENSURE_GUARD, GUARD_IMAGE } from "@/lib/overload-guard/server-guard";
import * as pitr from "@/lib/database-ops/pitr";
import { shortHash, singleFileTar } from "@polaris/deploy";
import { setEnvVar } from "@/lib/env-var-service";
import * as databases from "@/lib/database-service";
import * as servers from "@/lib/service-servers/service";
import * as moves from "@/lib/server-moves/service";
import { currentReleaseRef } from "@/lib/deploy/releases";
import { applyOutgoingHosts } from "@/lib/deploy/outgoing";
import { runDesiredStatePass } from "@/lib/deploy/desired-state";
import { restartForIsolation } from "@/lib/deploy/network-isolation";
import { sweepPagePreviews } from "@/lib/deploy/page-previews";
import { importPlatform } from "@/lib/deploy/platform-import/create";
import { readPlatform } from "@/lib/deploy/platform-import/sources";
import { setUpNewServer } from "@/lib/deploy/server-edge";
import { createVolume } from "@/lib/deploy-volume-service";
import { startDatabaseMove } from "@/lib/server-moves/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getOrCreateHostTarget } from "@/lib/deploy-target-service";
import { createAuth, provisionUser, seedDefaultRoles } from "@polaris/auth";

const dir = process.env.E2E_SERVERS_DIR ?? "";
const addressOf = (name: string) => readFileSync(join(dir, `${name}.address`), "utf8").trim();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Give a server the tunnel daemon this branch builds, when nobody can download it yet. */
function handOverTunnel(name: string): void {
    const image = process.env.E2E_TUNNEL_IMAGE;
    if (!image) return;
    const incus = (...args: string[]) => execFileSync("sudo", ["incus", ...args], { stdio: "inherit" });
    incus("file", "push", image, `${name}/root/tunnel.tar`);
    incus("exec", name, "--", "docker", "load", "-i", "/root/tunnel.tar");
}

/** Writes down each id it is given before saying so, and lists them all. */
const SITE = [
    "const fs = require('fs');",
    "fs.mkdirSync('/data', { recursive: true });",
    "fs.appendFileSync('/data/log', '');",
    "const site = require('http').createServer((ask, answer) => {",
    "const url = new URL(ask.url, 'http://site');",
    "if (url.pathname === '/all') return answer.end(fs.readFileSync('/data/log'));",
    "const id = url.searchParams.get('id');",
    "if (id) fs.appendFileSync('/data/log', id + ' ');",
    "answer.end('ok'); }).listen(3000);",
    "process.on('SIGTERM', () => { site.close(() => process.exit(0)); site.closeIdleConnections(); });"
].join(" ");

/** Adds a row, a connection each time, and keeps the number of each one that went in. */
const WRITER = [
    "touch /tmp/in /tmp/out;",
    'until psql "$DATABASE_URL" -qc "create table if not exists seen (id int primary key, at timestamptz default clock_timestamp())"; do sleep 1; done;',
    "i=0; while true; do i=$((i + 1));",
    'if psql "$DATABASE_URL" -qc "insert into seen (id) values ($i)" 2>>/tmp/why; then echo $i >> /tmp/in; else echo $i >> /tmp/out; fi;',
    "sleep 0.1; done"
].join(" ");

let ownerId = "";
let environmentId = "";
const server = { one: "", two: "" };
const target = { one: "", two: "" };

function get(address: string, host: string, path: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const ask = request(
            { host: address, port: 80, path, headers: { host }, timeout: 120_000, agent: false },
            (answer) => {
                let body = "";
                answer.setEncoding("utf8");
                answer.on("data", (chunk: string) => (body += chunk));
                answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body }));
                answer.on("error", reject);
            }
        );
        ask.on("timeout", () => ask.destroy(new Error("no answer in two minutes")));
        ask.on("error", reject);
        ask.end();
    });
}

/** Which copy of a service answers, on a connection of its own. */
function copyAnswering(address: string, host: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const ask = request({ host: address, port: 80, headers: { host }, agent: false }, (answer) => {
            answer.resume();
            resolve(String(answer.headers["x-copy"] ?? "") || null);
        });
        ask.on("error", reject);
        ask.end();
    });
}

/** Somebody asking ten times a second until told to stop. */
function visit(address: string, host: string) {
    const asked: Promise<void>[] = [];
    const written: string[] = [];
    const cut: string[] = [];
    let longest = 0;
    let next = 0;
    const timer = setInterval(() => {
        const id = `v${next++}`;
        const from = Date.now();
        asked.push(
            get(address, host, `/?id=${id}`)
                .then(({ status, body }) => {
                    if (status === 200 && body === "ok") written.push(id);
                    else cut.push(`${id}: ${status} ${body.slice(0, 80)}`);
                })
                .catch((error: Error) => void cut.push(`${id}: ${error.message}`))
                .finally(() => (longest = Math.max(longest, Date.now() - from)))
        );
    }, 100);
    return async (what: string) => {
        clearInterval(timer);
        await Promise.all(asked);
        console.log(
            `${what}: ${asked.length} requests, ${cut.length} refused, longest wait ${longest} ms`,
            cut.slice(0, 5)
        );
        return { written, cut, longest };
    };
}

async function answers(address: string, host: string): Promise<void> {
    let last = "";
    for (let look = 0; look < 60; look++) {
        const said = await get(address, host, "/").catch((error: Error) => ({
            status: 0,
            body: error.message
        }));
        if (said.status === 200) return;
        last = `${said.status} ${said.body.slice(0, 200)}`;
        await sleep(1000);
    }
    throw new Error(`${host} does not answer: ${last}`);
}

/** Wait for a move to get where it is going, the way the scheduled job would. */
async function follow(id: string, until: readonly string[]): Promise<string> {
    let seen = "";
    for (let look = 0; look < 800; look++) {
        const row = await prisma.serverMove.findUniqueOrThrow({ where: { id } });
        if (row.state !== seen) {
            console.log(`${new Date().toISOString()} ${row.kind} move: ${row.state} ${row.error ?? ""}`);
            seen = row.state;
        }
        if (until.includes(row.state)) return row.state;
        if (row.state === "failed") throw new Error(`the move failed: ${row.error}`);
        if (look % 20 === 19) await moves.sweepServerMoves();
        await sleep(500);
    }
    throw new Error(`the move stayed ${seen}`);
}

async function site(
    name: string,
    files: boolean,
    program = SITE
): Promise<{ id: string; host: string }> {
    const app = await deploys.createApplication(ownerId, {
        environmentId,
        targetId: target.one,
        name,
        sourceType: "image",
        sourceConfig: { imageRef: "node:22-alpine", command: ["node", "-e", program] },
        publishPort: false
    });
    if (files)
        await createVolume(ownerId, {
            applicationId: app.id,
            name: "data",
            mountPath: "/data",
            kind: "volume"
        });
    const host = await deploys.addApplicationDomain(app.id, ownerId, {
        hostname: `${name}.example.com`,
        targetPort: 3000,
        cert: "none"
    });
    expect(await deploys.deployAndWait(app.id, ownerId, ownerId)).toBeNull();
    await answers(addressOf("one"), host);
    return { id: app.id, host };
}

/** What a command in a container answers. */
async function said(on: string, container: string, command: string): Promise<string> {
    const row = await prisma.deployTarget.findUniqueOrThrow({ where: { id: on } });
    const ports = await getPorts(row, ownerId);
    try {
        const result = await ports.runIn(container, ["sh", "-c", command]);
        expect(result.code, result.output).toBe(0);
        return result.output.trim();
    } finally {
        await ports.dispose();
    }
}

async function moveAcross(app: { id: string; host: string }, what: string) {
    const stop = visit(addressOf("one"), app.host);
    await sleep(2000);
    const started = await moves.startServerMove({
        applicationId: app.id,
        ownerId,
        actorId: ownerId,
        serverId: server.two
    });
    console.log(what, JSON.stringify(started));
    if (!("id" in started)) throw new Error(`refused: ${JSON.stringify(started)}`);
    await follow(started.id, ["settling", "finished"]);
    // Both servers lead to it while the names change over.
    await answers(addressOf("two"), app.host);
    await sleep(5000);
    const seen = await stop(what);
    await moves.finishServerMove(app.id, ownerId);
    await follow(started.id, ["finished"]);
    await answers(addressOf("two"), app.host);
    return seen;
}

beforeAll(async () => {
    if (!dir) throw new Error("E2E_SERVERS_DIR must be set");
    await seedDefaultRoles();
    const user = await provisionUser(createAuth(), {
        email: "deployer@example.com",
        name: "Deployer",
        username: "deployer",
        password: `E2e-${randomBytes(16).toString("hex")}`
    });
    ownerId = user.id;
    const project = await deploys.createProject(ownerId, "Moves");
    environmentId = project.environments[0]!.id;
});

afterAll(async () => {
    await prisma.$disconnect();
});

describe("two servers", () => {
    it.each(["one", "two"] as const)("takes server %s and sets it up", async (name) => {
        const input = core.createHostSchema.parse({
            name,
            config: { address: addressOf(name), port: 22, username: "root", authMethod: "key" },
            credentials: { method: "key", privateKey: readFileSync(join(dir, "key"), "utf8") }
        });
        const { id } = await hosts.createHost(ownerId, input);
        server[name] = id;
        const row = await getOrCreateHostTarget(id, ownerId, name);
        target[name] = row.id;
        expect(row.runtime).toBe("compose");
        expect(await setUpNewServer(id, ownerId, name)).toEqual({ ok: true });
        handOverTunnel(name);
    });
});

describe("a service in use", () => {
    it("moves without a refused request", async () => {
        const app = await site("plain", false);
        const seen = await moveAcross(app, "a service with no files");
        expect(seen.cut).toEqual([]);
        expect(seen.longest).toBeLessThan(5000);
    });

    it("moves with its files, and holds whoever arrives meanwhile", async () => {
        const app = await site("shop", true);
        const seen = await moveAcross(app, "a service with files");
        expect(seen.cut).toEqual([]);
        expect(seen.longest).toBeLessThan(60_000);
        const kept = (await get(addressOf("two"), app.host, "/all")).body.split(" ");
        expect(seen.written.filter((id) => !kept.includes(id))).toEqual([]);
        expect(new Set(kept).size).toBe(kept.length);
    });

    it("is deployed again without a refused request", async () => {
        const app = await site("again", false);
        const stop = visit(addressOf("one"), app.host);
        await sleep(2000);
        expect(await deploys.deployAndWait(app.id, ownerId, ownerId)).toBeNull();
        await sleep(15_000);
        expect((await stop("a new deploy")).cut).toEqual([]);
    });

    it("restarts beside the others, refusing nobody, and a stopped one stays stopped", async () => {
        const apps = [];
        for (const name of ["fleet-a", "fleet-b", "fleet-c", "fleet-d"]) apps.push(await site(name, false));
        const shut = apps.pop()!;
        await deploys.setApplicationRunning(shut.id, ownerId, false);
        const ids = apps.map((app) => app.id);
        const stops = apps.map((app) => visit(addressOf("one"), app.host));
        const from = new Date();
        await restartForIsolation(
            [
                {
                    environmentId,
                    projectId: "",
                    change: "restart",
                    from: "environment",
                    databaseIds: [],
                    applicationIds: ids
                }
            ],
            ownerId,
            ownerId
        );
        const runs = () =>
            prisma.deployment.findMany({
                where: { deployableId: { in: ids }, createdAt: { gte: from } },
                select: { status: true, startedAt: true, finishedAt: true, error: true }
            });
        for (let look = 0; look < 300 && (await runs()).some((run) => !run.finishedAt); look++)
            await sleep(500);
        await sleep(15_000);
        for (const [index, stop] of stops.entries())
            expect((await stop(`${index + 1} of 3 restarted together`)).cut).toEqual([]);

        const done = await runs();
        expect(done.map((run) => run.status)).toEqual(["running", "running", "running"]);
        // Every one started before the first was done.
        const firstEnd = Math.min(...done.map((run) => run.finishedAt!.getTime()));
        expect(done.filter((run) => run.startedAt!.getTime() < firstEnd).length).toBeGreaterThan(1);

        // The pass that keeps stopped services down leaves it alone when nobody asked,
        // and leaves it up once somebody deploys it.
        await runDesiredStatePass();
        expect((await get(addressOf("one"), shut.host, "/")).status).not.toBe(200);
        expect(await deploys.deployAndWait(shut.id, ownerId, ownerId)).toBeNull();
        await runDesiredStatePass();
        await answers(addressOf("one"), shut.host);
    });

    it("has a picture of its front page taken, and leaves no browser behind", async () => {
        const app = await site("pictured", false);
        // The newest release goes first, so this one is in the first pass.
        await sweepPagePreviews(Date.now() + 60_000);
        const taken = await prisma.servicePreview.findUniqueOrThrow({ where: { applicationId: app.id } });
        expect(taken.takenAt).not.toBeNull();
        expect(Buffer.from(taken.image!).subarray(8, 12).toString()).toBe("WEBP");
        const left = execFileSync("sudo", [
            ...["incus", "exec", "one", "--", "docker", "ps", "-a"],
            ...["--filter", "name=polaris-preview-", "--format", "{{.Names}}"]
        ]);
        expect(left.toString().trim()).toBe("");
    });
});

describe("a database in use", () => {
    it("moves away from the service that writes to it, and loses nothing", async () => {
        const db = await databases.createDatabase(ownerId, {
            environmentId,
            targetId: target.one,
            name: "store",
            engine: "postgres",
            privileges: "owner"
        });
        expect(await databases.deployDatabaseAndWait(db.id, ownerId, ownerId)).toBeNull();
        const app = await deploys.createApplication(ownerId, {
            environmentId,
            targetId: target.one,
            name: "writer",
            sourceType: "image",
            sourceConfig: { imageRef: "postgres:17-alpine", command: ["sh", "-c", WRITER] },
            publishPort: false
        });
        await setEnvVar("application", app.id, ownerId, {
            key: "DATABASE_URL",
            value: "${{store.DATABASE_URL}}",
            isSecret: true
        });
        expect(await deploys.deployAndWait(app.id, ownerId, ownerId)).toBeNull();
        await sleep(10_000);

        const started = await startDatabaseMove({
            databaseId: db.id,
            ownerId,
            actorId: ownerId,
            serverId: server.two
        });
        if (!("id" in started)) throw new Error(`refused: ${JSON.stringify(started)}`);
        if ((await follow(started.id, ["settling", "finished"])) === "settling")
            await moves.finishServerMove(db.id, ownerId);
        await follow(started.id, ["finished"]);
        await sleep(10_000);

        const service = await prisma.application.findUniqueOrThrow({
            where: { id: app.id },
            include: { environment: { include: { project: true } } }
        });
        const writer = (await currentReleaseRef(service)).name;
        const moved = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
        expect(moved.targetId).toBe(target.two);

        // The last one it is sure of, read before what the database holds.
        const last = Number(await said(target.one, writer, "tail -n 1 /tmp/in"));
        const refused = await said(target.one, writer, "cat /tmp/out /tmp/why | tail -n 20");
        const ask = (sql: string) =>
            said(
                target.two,
                moved.containerName,
                `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "${sql}"`
            );
        const holds = Number(await ask(`select count(*) from seen where id <= ${last}`));
        const missed = Number(await said(target.one, writer, "wc -l < /tmp/out"));
        const longest = await ask(
            "select max(gap) from (select at - lag(at) over (order by id) as gap from seen) as gaps"
        );
        console.log(
            `a database: ${last} writes, ${missed} refused, longest between two ${longest}`,
            refused
        );
        // One the engine was busy with when it stopped may have to be asked again.
        expect(missed).toBeLessThanOrEqual(1);
        expect(holds).toBeGreaterThanOrEqual(last - missed);
    });
});

/** What somebody had there before Polaris: a database and a service with a volume, a
 *  folder and a file of the server, talking over a network of their own. */
const BEFORE = [
    "set -e",
    "docker network create old",
    "mkdir -p /srv/old/notes",
    "echo from-a-folder > /srv/old/notes/note",
    "echo from-a-file > /srv/old/greeting.txt",
    "own='--label com.docker.compose.project=old --label com.docker.compose.service'",
    "docker run -d --name old-db-1 --network old --network-alias db -e POSTGRES_PASSWORD=old-password-1 -e POSTGRES_DB=shop $own=db postgres:17-alpine",
    "docker run -d --name old-web-1 --network old -v old_media:/media -v /srv/old/notes:/notes -v /srv/old/greeting.txt:/etc/greeting.txt:ro -e DATABASE_URL=postgres://postgres:old-password-1@db:5432/shop $own=web node:22-alpine node -e 'setInterval(() => {}, 1000)'",
    "docker exec old-web-1 sh -c 'echo from-a-volume > /media/file && chown 1000:1000 /media/file'",
    "until docker exec old-db-1 psql -h 127.0.0.1 -U postgres -d shop -c 'create table goods as select generate_series(1, 5000) as id'; do sleep 1; done"
].join("\n");

describe("a database whose server is lost", () => {
    it("is rebuilt on another one from its copied history, as it was at the moment asked for", async () => {
        const db = await databases.createDatabase(ownerId, {
            environmentId,
            targetId: target.one,
            name: "ledger",
            engine: "postgres",
            privileges: "owner"
        });
        expect(await databases.deployDatabaseAndWait(db.id, ownerId, ownerId)).toBeNull();
        await pitr.setPitr(db.id, ownerId, ownerId, { enabled: true, keepDays: 1 });
        for (let look = 0; look < 180; look++) {
            if (await prisma.databaseBaseBackup.count({ where: { databaseId: db.id } })) break;
            await sleep(1000);
        }
        const row = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
        const ask = (on: string, container: string, sql: string) =>
            said(on, container, `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "${sql}"`);
        await ask(
            target.one,
            row.containerName,
            "create table paid (id int primary key); insert into paid select generate_series(1, 20000)"
        );
        await sleep(2000);
        const moment = new Date();
        await sleep(2000);
        await ask(target.one, row.containerName, "delete from paid");
        expect(await pitr.copyEveryArchive()).toMatchObject({ failed: 0 });
        const files = await prisma.databaseArchiveCopy.findMany({ where: { databaseId: db.id } });
        console.log("copied:", files.map((one) => `${one.kind} ${one.bytes}`).join(", "));
        expect(new Set(files.map((one) => one.kind))).toEqual(new Set(["log", "base"]));

        // Everything the original had on its server goes.
        const ports = await getPorts(
            await prisma.deployTarget.findUniqueOrThrow({ where: { id: target.one } }),
            ownerId
        );
        try {
            await ports.runIn(row.containerName, ["sh", "-c", "rm -rf /polaris-pitr/*"]);
            await ports.composeDown(`polaris-db-${shortHash(db.id, 8)}`);
        } finally {
            await ports.dispose();
        }
        await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: "failed" } });

        const { databaseId } = await pitr.recoverToTime(db.id, ownerId, ownerId, {
            target: moment,
            name: "ledger back",
            serverId: server.two
        });
        let done = "";
        for (let look = 0; look < 300 && done !== "succeeded"; look++) {
            const work = await prisma.databaseOperation.findFirst({
                where: { databaseId, kind: "recover" }
            });
            done = work?.status ?? "";
            if (done === "failed") throw new Error(`the recovery failed: ${work?.error}`);
            await sleep(1000);
        }
        expect(done).toBe("succeeded");
        const back = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: databaseId } });
        expect(back.targetId).toBe(target.two);
        expect(
            (await ask(target.two, back.containerName, "select count(*) from paid")).trim()
        ).toBe("20000");
        await ask(target.two, back.containerName, "insert into paid values (20001)");
    });
});

describe("containers that were already there", () => {
    it("come with their files and data, and keep running", async () => {
        execFileSync("sudo", ["incus", "exec", "one", "--", "sh", "-c", BEFORE], { stdio: "inherit" });
        const chooser = { id: ownerId, isAdmin: true };
        const plan = await readPlatform({ kind: "containers", serverId: server.one }, {}, chooser);
        expect(plan.projects.map((project) => project.name)).toEqual(["old"]);
        const there = plan.projects[0]!.environments[0]!;
        expect(there.left).toEqual([]);
        expect(there.databases.map((one) => [one.name, one.version, one.others])).toEqual([["db", "17", []]]);
        // Only what was given to it, not what its image already had.
        expect(there.services.map((one) => [one.name, one.variables.map((entry) => entry.key)])).toEqual([
            ["web", ["DATABASE_URL"]]
        ]);

        const made = await importPlatform({
            plan,
            choice: {
                services: new Set(there.services.map((one) => one.id)),
                databases: new Map(there.databases.map((one) => [one.id, null])),
                domains: false
            },
            ownerId,
            orgId: null,
            chooser,
            targetId: target.one
        });
        expect(made).toMatchObject({ services: 1, databases: 1, warnings: [] });

        const inIt = { environment: { projectId: made.projectId } };
        const db = await prisma.managedDatabase.findFirstOrThrow({ where: inIt });
        const count = 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*) from goods"';
        expect(await said(target.one, db.containerName, count)).toBe("5000");

        // The services start on their own once the import has answered.
        let web = "";
        for (let look = 0; look < 120 && !web; look++) {
            const app = await prisma.application.findFirstOrThrow({
                where: inIt,
                include: { environment: { include: { project: true } } }
            });
            if (app.currentDeploymentId) web = (await currentReleaseRef(app)).name;
            else await sleep(1000);
        }
        expect(web).not.toBe("");
        const files = "cat /media/file /notes/note /etc/greeting.txt; stat -c %u /media/file";
        expect((await said(target.one, web, files)).split("\n")).toEqual([
            "from-a-volume",
            "from-a-folder",
            "from-a-file",
            "1000"
        ]);
        expect(await said(target.one, web, "echo $DATABASE_URL")).toMatch(
            new RegExp(`^postgres://[^@]+@${db.containerName}:5432/shop$`)
        );
        const still = execFileSync("sudo", [
            ...["incus", "exec", "one", "--", "docker", "ps"],
            ...["--filter", "name=old-", "--format", "{{.Names}}"]
        ]);
        // The ones made from them are named after them, so they are listed too.
        expect(still.toString().trim().split("\n")).toEqual(
            expect.arrayContaining(["old-db-1", "old-web-1"])
        );
    });
});

/** Whether a program in a container gets an answer, going out the way it is told to
 *  or - with the variables taken away - by itself. */
async function reaches(container: string, url: string, alone = false): Promise<boolean> {
    const without = "env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u NODE_USE_ENV_PROXY";
    const ask = `fetch("${url}", { signal: AbortSignal.timeout(15000) }).then((a) => console.log(a.status < 400 ? "in" : "out"), () => console.log("out"))`;
    return (await said(target.one, container, `${alone ? without : ""} node -e '${ask}'`)) === "in";
}

describe("a service on two servers at once", () => {
    it("answers on both, takes a new version on both, and goes on when its own is gone", async () => {
        const { id, host } = await site("both", false);
        const input = { applicationId: id, ownerId, actorId: ownerId };
        expect(await servers.addServer({ ...input, serverId: server.two })).toBeNull();
        const other = async (done: (row: { deploymentId: string | null }) => boolean) => {
            for (let look = 0; look < 240; look++) {
                const row = await prisma.serviceServer.findFirst({ where: { applicationId: id } });
                if (row?.error) throw new Error(`${row.error}: ${row.detail}`);
                if (row && done(row)) return;
                if (look % 20 === 19) await servers.sweepServiceServers();
                await sleep(500);
            }
            throw new Error("the other server did not get there");
        };
        await other((row) => row.deploymentId !== null);
        await answers(addressOf("two"), host);

        // A new version reaches both, and nobody on either is turned away.
        const stop = [visit(addressOf("one"), host), visit(addressOf("two"), host)];
        await sleep(2000);
        expect(await deploys.deployAndWait(id, ownerId, ownerId)).toBeNull();
        const { currentDeploymentId } = await prisma.application.findUniqueOrThrow({
            where: { id }
        });
        await other((row) => row.deploymentId === currentDeploymentId);
        await sleep(15_000);
        for (const [at, end] of stop.entries())
            expect((await end(`a deploy, seen on server ${at + 1}`)).cut).toEqual([]);

        // Its own server is gone: nothing answers where Polaris knows it to be.
        const onTwo = visit(addressOf("two"), host);
        await prisma.host.update({ where: { id: server.one }, data: { address: "192.0.2.1" } });
        try {
            await servers.sweepServiceServers();
            await servers.sweepServiceServers(Date.now() + 61_000);
        } finally {
            await prisma.host.update({
                where: { id: server.one },
                data: { address: addressOf("one") }
            });
        }
        expect((await prisma.application.findUniqueOrThrow({ where: { id } })).targetId).toBe(
            target.two
        );
        expect((await onTwo("its own server gone")).cut).toEqual([]);

        // Back, it is one of its servers again, until it is taken off.
        await deploys.syncAppRoutes();
        await answers(addressOf("one"), host);
        const row = await prisma.serviceServer.findFirstOrThrow({ where: { applicationId: id } });
        expect(row.targetId).toBe(target.one);
        await servers.removeServer({ ...input, id: row.id });
        await sleep(2000);
        await servers.sweepServiceServers(Date.now() + 3 * 60_000);
        expect(await prisma.serviceServer.count({ where: { applicationId: id } })).toBe(0);
        await answers(addressOf("two"), host);
        await deploys.deleteApplication(id, ownerId);
    });
});

describe("an environment that limits where its services connect to", () => {
    it("answers its visitors, and goes out only to what is listed", async () => {
        const { projectId } = await prisma.environment.findUniqueOrThrow({
            where: { id: environmentId }
        });
        const closed = await prisma.environment.create({
            data: { projectId, name: "Closed", slug: "closed" }
        });
        await deploys.setEnvironmentNetworkMode(closed.id, ownerId, "limited", ["registry.npmjs.org"]);
        const names: string[] = [];
        for (const name of ["shut", "beside"]) {
            const app = await deploys.createApplication(ownerId, {
                environmentId: closed.id,
                targetId: target.one,
                name,
                sourceType: "image",
                sourceConfig: { imageRef: "node:24-alpine", command: ["node", "-e", SITE] },
                publishPort: false
            });
            const host = await deploys.addApplicationDomain(app.id, ownerId, {
                hostname: `${name}.example.com`,
                targetPort: 3000,
                cert: "none"
            });
            expect(await deploys.deployAndWait(app.id, ownerId, ownerId)).toBeNull();
            await answers(addressOf("one"), host);
            const row = await prisma.application.findUniqueOrThrow({
                where: { id: app.id },
                include: { environment: { include: { project: true } } }
            });
            names.push((await currentReleaseRef(row)).name);
        }
        const shut = names[0]!;
        expect(await reaches(shut, "https://registry.npmjs.org/-/ping")).toBe(true);
        expect(await reaches(shut, "https://example.com/")).toBe(false);
        expect(await reaches(shut, "https://registry.npmjs.org/-/ping", true)).toBe(false);
        expect(await reaches(shut, "http://beside.polaris.internal:3000/")).toBe(true);
        expect(await reaches(shut, "http://beside:3000/")).toBe(true);

        // A longer list reaches what is running, which is not started again.
        const since = "stat -c %Y /proc/1";
        const before = await said(target.one, shut, since);
        await deploys.setEnvironmentNetworkMode(closed.id, ownerId, "limited", ["example.com"]);
        expect(await applyOutgoingHosts(closed.id)).toEqual([]);
        let open = false;
        for (let look = 0; look < 30 && !open; look++) {
            open = await reaches(shut, "https://example.com/");
            if (!open) await sleep(1000);
        }
        expect(open).toBe(true);
        expect(await reaches(shut, "https://registry.npmjs.org/-/ping")).toBe(false);
        expect(await said(target.one, shut, since)).toBe(before);
    });
});

describe("a build", () => {
    /** One step that holds 300 MB at once. */
    const HEAVY = [
        "FROM node:22-alpine",
        "RUN node -e \"const b = Buffer.alloc(300 * 1048576, 1); console.log('held', b.length)\""
    ].join("\n");
    const group = (file: string) =>
        execFileSync("sudo", [
            ...["incus", "exec", "one", "--", "cat", `/sys/fs/cgroup/polaris-build.slice/${file}`]
        ])
            .toString()
            .trim();

    it("stays within its limits, and behind the services when it has none", async () => {
        const row = await prisma.deployTarget.findUniqueOrThrow({ where: { id: target.one } });
        const ports = await getPorts(row, ownerId);
        let said = "";
        const build = (memoryMb?: number) =>
            ports.build(
                {
                    tag: "polaris/heavy:1",
                    contextTar: Readable.from([singleFileTar("Dockerfile", HEAVY)]),
                    noCache: true,
                    ...(memoryMb ? { limits: { group: "heavy", cpus: 0.5, memoryMb } } : {})
                },
                (chunk) => void (said += chunk.toString())
            );
        try {
            await expect(build(128)).rejects.toThrow("the build exited with code");
            expect(said).not.toContain("without limits");
            expect(group("heavy/cpu.max")).toBe("50000 100000");
            expect(Number(/^oom_kill (\d+)$/m.exec(group("heavy/memory.events"))?.[1])).toBeGreaterThan(0);

            said = "";
            await build(1024);
            expect(said).toContain("held 314572800");

            await build();
            expect(group("cpu.weight")).toBe("20");
            expect(group("any/memory.max")).toBe("max");
            expect(Number(/^usage_usec (\d+)$/m.exec(group("any/cpu.stat"))?.[1])).toBeGreaterThan(0);
        } catch (error) {
            console.log(said.slice(-3000));
            throw error;
        } finally {
            await ports.dispose();
        }
    });
});

const incus = (...args: string[]) => execFileSync("sudo", ["incus", ...args], { stdio: "inherit" });

/** Run the guard this branch builds on the first server. */
async function guardOne(): Promise<void> {
    const image = process.env.E2E_GUARD_IMAGE;
    if (!image) throw new Error("E2E_GUARD_IMAGE must be set");
    incus("file", "push", image, "one/root/guard.tar");
    incus("exec", "one", "--", "docker", "load", "-i", "/root/guard.tar");
    const install = ENSURE_GUARD.replaceAll(GUARD_IMAGE, "polaris-hostd:e2e");
    expect(await onServer(server.one, install)).toMatch(/POLARIS_GUARD=(started|running)/);
}

async function releaseOf(applicationId: string) {
    const row = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        include: { environment: { include: { project: true } } }
    });
    const release = await prisma.deployment.findUniqueOrThrow({
        where: { id: row.currentDeploymentId! }
    });
    return { row, release, name: (await currentReleaseRef(row)).name };
}

/** Whether a container is the release's first copy or one after it, and not what stands
 *  beside each to answer its private name on port 80. */
const copiesIn = (container: string, name: string) =>
    container === name ||
    (container.startsWith(`${name}-r`) && /^\d+$/.test(container.slice(name.length + 2)));

describe("a busy service with Polaris away", () => {
    /** Busy most of the time, and says which copy it is. */
    const BUSY = `${SITE.replace("answer.end('ok')", "answer.setHeader('x-copy', require('os').hostname()); answer.end('ok')")} setInterval(() => { const end = Date.now() + 60; while (Date.now() < end); }, 100);`;

    it("is given copies by its server and loses them again, refusing nobody", async () => {
        await guardOne();
        const app = await site("busy", false, BUSY);
        const range = (min: number, max: number) => ({
            min,
            max,
            cpuPercent: 5,
            requestsPerCopy: null
        });
        const settings = {
            replicas: 1,
            balancing: core.edgeBalancingSchema.parse({}),
            limits: { cpus: null, memoryMb: null },
            sleepAfterMinutes: null
        };
        const scaled = (autoscale: ReturnType<typeof range> | null, replicas = 1) =>
            scaling.setServiceScaling(app.id, ownerId, ownerId, {
                ...settings,
                replicas,
                autoscale
            });
        await scaled(range(1, 3));
        for (let look = 0; look < 20; look++) {
            await syncServerCopies();
            const { release } = await releaseOf(app.id);
            if (release.serverCopies && JSON.parse(release.serverCopies).live) break;
            await sleep(5000);
        }
        const { release, name } = await releaseOf(app.id);
        expect(release.serverCopies).toContain('"live":true');
        await answers(addressOf("one"), app.host);

        const running = async () =>
            ((await onServer(server.one, `docker ps --format '{{.Names}}'`)) ?? "")
                .split(/\s+/)
                .filter((one) => copiesIn(one, name));
        const until = async (count: number, seconds: number) => {
            for (let look = 0; look < seconds / 5; look++) {
                if ((await running()).length === count) return;
                await sleep(5000);
            }
            console.log(await onServer(server.one, "docker logs --tail 50 polaris-guard 2>&1"));
            throw new Error(`${count} copies expected, not ${(await running()).join(" ")}`);
        };

        // From here nothing of Polaris touches that server, until the range changes.
        const stop = visit(addressOf("one"), app.host);
        await until(3, 240);
        // Every one of them is led to.
        const seen = new Set<string>();
        for (let ask = 0; ask < 200 && seen.size < 3; ask++) {
            seen.add((await copyAnswering(addressOf("one"), app.host)) ?? "");
            await sleep(100);
        }
        expect(seen.size).toBe(3);

        await syncServerCopies();
        expect((await releaseOf(app.id)).row.replicas).toBe(3);
        const told = await prisma.activity.findMany({
            where: { subjectId: app.id, action: "autoscaled-cpu" }
        });
        expect(told.at(-1)?.toValue).toBe("3");

        await scaled(range(1, 2));
        await until(2, 120);
        // A new version starts with as many, and the old one leaves nothing behind.
        expect(await deploys.deployAndWait(app.id, ownerId, ownerId)).toBeNull();
        expect((await releaseOf(app.id)).release.replicas).toBe(2);
        await until(0, 120);

        // Back to a number of its own, more and then fewer than its server had.
        const next = async (count: number) => {
            const { name: now } = await releaseOf(app.id);
            const all = (await onServer(server.one, "docker ps --format '{{.Names}}'")) ?? "";
            return all.split(/\s+/).filter((one) => copiesIn(one, now)).length === count;
        };
        for (const count of [3, 1]) {
            await scaled(null, count);
            for (let look = 0; look < 24 && !(await next(count)); look++) await sleep(5000);
            expect(await next(count), `${count} copies`).toBe(true);
        }
        await sleep(5000);
        const { cut } = await stop("scaled by its server");
        expect(cut).toEqual([]);
        const { name: now } = await releaseOf(app.id);
        await deploys.setApplicationRunning(app.id, ownerId, false);
        const left = await onServer(server.one, "docker ps --format '{{.Names}}'");
        expect((left ?? "").split(/\s+/).filter((one) => copiesIn(one, now))).toEqual([]);
    });
});

describe("scheduled jobs with Polaris away", () => {
    it("go on by themselves, through a restart of their server, each once", async () => {
        await guardOne();

        const app = await site("nightly", true);
        const command = "date +%s >> /data/ran; echo ran";
        const job = await crons.saveServiceCron(
            app.id,
            core.serviceCronInputSchema.parse({ name: "each minute", schedule: "* * * * *", command }),
            ownerId
        );
        let taken = false;
        for (let look = 0; look < 12 && !taken; look++) {
            await syncServerTimetables();
            const row = await prisma.serviceCron.findUniqueOrThrow({ where: { id: job.id } });
            taken = row.runsOnHostId === server.one;
            if (!taken) await sleep(5000);
        }
        expect(taken).toBe(true);
        // Not Polaris's to start any more, even late.
        expect((await crons.tickServiceCrons(new Date(Date.now() + 120_000))).started).toBe(0);

        // From here nothing of Polaris touches that server.
        await sleep(130_000);
        incus("restart", "one");
        await sleep(130_000);

        const row = await prisma.application.findUniqueOrThrow({
            where: { id: app.id },
            include: { environment: { include: { project: true } } }
        });
        const { name } = await currentReleaseRef(row);
        const ran = (await said(target.one, name, "cat /data/ran")).split(/\s+/).map(Number);
        const minutes = ran.map((at) => Math.floor(at / 60));
        console.log("ran at", ran.join(" "));
        expect(ran.length).toBeGreaterThanOrEqual(3);
        expect(new Set(minutes).size).toBe(minutes.length);

        await syncServerTimetables();
        const kept = await prisma.serviceCronRun.findMany({ where: { cronId: job.id } });
        console.log("kept", kept.map((one) => `${one.status} ${one.error ?? ""}`).join(", "));
        // The last one may still be on its way to being written down.
        const done = kept.filter((one) => one.status === "succeeded");
        expect(done.length).toBeGreaterThanOrEqual(ran.length - 1);
        expect(done[0]!.output).toContain("ran");

        await crons.deleteServiceCron(app.id, job.id);
        await syncServerTimetables();
        const count = await said(target.one, name, "wc -l < /data/ran");
        await sleep(70_000);
        expect(await said(target.one, name, "wc -l < /data/ran")).toBe(count);
    });
});
