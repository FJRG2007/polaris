/**
 * Containers already running on one of Polaris's own servers, started there by
 * hand, by Compose or by something that has since gone.
 *
 * Nothing is asked for but the server: the engine says what each container was
 * given, and - being on the same machine - its files and its databases' data can
 * be brought as well. A Compose project or a swarm stack is a project here; the
 * containers in neither are one more. Everything here only reads.
 *
 * Server-only.
 */

import { z } from "zod";
import * as plan from "./plan";
import * as http from "./http";
import { getPorts } from "../runtime";
import * as portainer from "./portainer";
import { inBatches } from "@/lib/chat/bounded";
import type { DockerDriver } from "@polaris/docker";
import type { RuntimePorts } from "@polaris/deploy";
import { isPolarisPart } from "@/lib/polaris-parts";
import { hostDockerDriver, localDockerDriver } from "@/lib/docker-service";
import { fileContentProblem, filePathProblem, MAX_SERVICE_FILE_BYTES } from "../service-files-schema";

const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";
const ONE_OFF_LABEL = "com.docker.compose.oneoff";
const BUILT_LABEL = "com.docker.compose.image.builder";
const STACK_LABEL = "com.docker.stack.namespace";
const STACK_SERVICE_LABEL = "com.docker.swarm.service.name";

const image = portainer.imageDefaults.extend({ RepoDigests: z.array(z.string()).nullish().catch(null) });
const found = portainer.inspected.extend({ Image: http.text });
type Found = z.output<typeof found>;

/** Containers looked into at a time: each is a few questions to its engine. */
const AT_ONCE = 6;
/** What one question inside a container may take. */
const ASK_MS = 20_000;
/** What an image without its own description still puts in every container. */
const EVERY_IMAGE = new Set(["PATH", "HOSTNAME", "HOME", "TERM"]);

/** Everything that is Polaris: its own stack, and all it starts. */
const ours = (row: { name: string; composeProject: string | null; composeService: string | null }): boolean =>
    isPolarisPart(row) || /^polaris(-|$)/.test(row.composeProject ?? row.name) || row.name.startsWith("polaris-");

/** Run a reading command inside, or "" where it cannot be: a container with no
 *  such tool is an ordinary one. */
async function ask(ports: RuntimePorts, container: string, argv: readonly string[]): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ASK_MS);
    });
    const said = await Promise.race([ports.runIn(container, argv).catch(() => null), late]);
    clearTimeout(timer);
    return said?.code === 0 ? said.output : "";
}

const lines = (text: string): string[] =>
    text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

/** A small text file as it is, or null for anything else. */
async function textOf(ports: RuntimePorts, container: string, path: string): Promise<string | null> {
    try {
        const parts: Uint8Array[] = [];
        let size = 0;
        const reader = (await ports.readFile(container, path)).getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_SERVICE_FILE_BYTES) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            parts.push(value);
        }
        const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
        return fileContentProblem(text) ? null : text;
    } catch {
        return null;
    }
}

const clean = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** What of the machine itself is mounted: folders become volumes, small files
 *  files, and the rest - sockets, devices - stays as it was, to be said. */
async function mountsOf(ports: RuntimePorts, container: string, mounts: Found["Mounts"]) {
    const bound = mounts.filter((mount) => mount.Type === "bind" && mount.Destination);
    const at = bound.map((mount) => clean(mount.Destination ?? "")).filter((path) => /^\/[^\0]+$/.test(path));
    const kinds = async (type: "d" | "f") =>
        at.length === 0
            ? new Set<string>()
            : new Set(lines(await ask(ports, container, ["find", ...at, "-maxdepth", "0", "-type", type])));
    const [folders, single] = [await kinds("d"), await kinds("f")];
    const files: { path: string; content: string }[] = [];
    // The machine's own settings, which every machine has its own of.
    const system = (source: string) => /^\/(dev|proc|sys|run|var\/run|etc\/(localtime|timezone|hosts|resolv\.conf|passwd|group|shadow))(\/|$)/.test(source);
    const kept: Found["Mounts"] = [];
    const volumes: Record<string, string | null> = {};
    for (const mount of mounts) {
        const path = clean(mount.Destination ?? "");
        if (mount.Type === "volume" && mount.Name) volumes[path] = mount.Name;
        if (mount.Type !== "bind" || system(mount.Source ?? "")) {
            kept.push(mount);
            continue;
        }
        if (folders.has(path)) {
            volumes[path] = null;
            kept.push({ ...mount, Type: "volume", Name: (mount.Source ?? "").split("/").filter(Boolean).at(-1) ?? "" });
            continue;
        }
        const content = single.has(path) && !filePathProblem(path) ? await textOf(ports, container, path) : null;
        if (content === null) kept.push(mount);
        else files.push({ path, content });
    }
    return { mounts: kept, files, volumes };
}

/** A password an engine's image was given as a file, read as the image reads it. */
async function secretsFromFiles(
    ports: RuntimePorts,
    container: string,
    variables: Readonly<Record<string, string>>
): Promise<Record<string, string>> {
    const out: Record<string, string> = { ...variables };
    for (const [key, path] of Object.entries(variables)) {
        const plain = /^((?:POSTGRES|MYSQL|MARIADB|MONGO)_\w+)_FILE$/.exec(key)?.[1];
        if (!plain || out[plain] || !path.startsWith("/")) continue;
        const text = (await textOf(ports, container, path))?.trim();
        if (text) out[plain] = text;
    }
    return out;
}

const MAJOR: Readonly<Record<string, string>> = {
    postgres: "PG_MAJOR",
    mysql: "MYSQL_MAJOR",
    mariadb: "MARIADB_VERSION",
    mongo: "MONGO_MAJOR",
    redis: "REDIS_VERSION"
};
const OWN_NAMES = new Set([
    "postgres",
    "template0",
    "template1",
    "mysql",
    "sys",
    "information_schema",
    "performance_schema",
    "admin",
    "config",
    "local"
]);

/** The databases an engine holds, without its own. */
async function databasesIn(
    ports: RuntimePorts,
    container: string,
    engine: string,
    login: { username: string; password: string; database: string }
): Promise<string[]> {
    const env = (key: string) => (login.password ? ["env", `${key}=${login.password}`] : []);
    const mongo = "db.adminCommand({listDatabases:1,nameOnly:true}).databases.forEach(function(d){print(d.name)})";
    const account = login.username
        ? ["--username", login.username, "--password", login.password, "--authenticationDatabase", "admin"]
        : [];
    const asked: readonly (readonly string[])[] =
        engine === "postgres"
            ? [
                  [
                      ...env("PGPASSWORD"),
                      "psql",
                      "-U",
                      login.username,
                      "-d",
                      login.database,
                      "-Atc",
                      "SELECT datname FROM pg_database WHERE NOT datistemplate"
                  ]
              ]
            : engine === "mongo"
              ? ["mongosh", "mongo"].map((tool) => [tool, "--quiet", ...account, "--eval", mongo, "admin"])
              : engine === "redis"
                ? []
                : ["mysql", "mariadb"].map((tool) => [
                      ...env("MYSQL_PWD"),
                      tool,
                      `-u${login.username}`,
                      "-N",
                      "-e",
                      "SHOW DATABASES"
                  ]);
    for (const argv of asked) {
        const names = lines(await ask(ports, container, argv));
        if (names.length > 0) return names.filter((name) => !OWN_NAMES.has(name));
    }
    return [];
}

/** A container of an engine, with what it takes to bring its data. */
async function withData(
    ports: RuntimePorts,
    database: plan.PlatformDatabase,
    seen: Seen
): Promise<plan.PlatformDatabase> {
    const variables = seen.part.variables ?? {};
    const root = variables.MYSQL_ROOT_PASSWORD || variables.MARIADB_ROOT_PASSWORD;
    const sql = database.engine === "mysql" || database.engine === "mariadb";
    const login = {
        // Root reads routines and other accounts' tables; the app's own may not.
        username: sql && root ? "root" : (database.username ?? ""),
        password: (sql && root ? root : database.password) ?? "",
        database: database.database ?? ""
    };
    const names = await databasesIn(ports, seen.name, database.engine, login);
    const main = login.database || names[0] || "";
    const version = database.version ?? /^\d+(\.\d+)*/.exec(seen.given.get(MAJOR[database.engine] ?? "") ?? "")?.[0] ?? null;
    return {
        ...database,
        version,
        database: main || null,
        url: null,
        others: names.filter((name) => name !== main),
        ...(database.engine === "redis" || main
            ? { held: { container: seen.name, ...login, database: main } }
            : {})
    };
}

interface Seen {
    readonly name: string;
    readonly part: plan.Part;
    /** Everything in its environment, its image's own included. */
    readonly given: ReadonlyMap<string, string>;
    readonly volumes: Readonly<Record<string, string | null>>;
}

export async function readContainers(
    serverId: string,
    values: Readonly<Record<string, string>>,
    reader: { readonly id: string; readonly isAdmin: boolean }
): Promise<plan.PlatformPlan> {
    const local = serverId === "local";
    // This machine belongs to nobody in particular, and what runs on it may be
    // anybody's. A server somebody added is opened only for them.
    if (local && !reader.isAdmin) throw new http.PlatformRefusal("serverOwner");
    let driver: DockerDriver | null = null;
    let ports: RuntimePorts | null = null;
    try {
        driver = local ? localDockerDriver() : await hostDockerDriver(serverId, reader.id);
        ports = await getPorts(
            {
                id: "",
                kind: local ? "local" : "host",
                hostId: local ? null : serverId,
                runtime: "compose",
                proxyNetwork: ""
            },
            reader.id
        );
        return await readFrom(driver, ports, values, await looseName());
    } catch (error) {
        if (error instanceof http.PlatformRefusal) throw error;
        console.error("platform-import: the containers of a server were not read:", error);
        throw new http.PlatformRefusal("serverSilent");
    } finally {
        await driver?.dispose().catch(() => undefined);
        await ports?.dispose().catch(() => undefined);
    }
}

/** What the project of the containers in no project is called, for who asks. */
async function looseName(): Promise<string> {
    try {
        const { getTranslations } = await import("@/lib/i18n/request");
        return (await getTranslations("deployServer"))("platform.loose");
    } catch {
        // Nobody is asking from a screen.
        return "Containers";
    }
}

async function readFrom(
    driver: DockerDriver,
    ports: RuntimePorts,
    values: Readonly<Record<string, string>>,
    loose: string
): Promise<plan.PlatformPlan> {
    const rows = (await driver.listContainers(false)).filter((row) => !ours(row));
    const seen = new Map<string, Seen>();
    const projects = new Map<string, { name: string; parts: plan.Part[]; left: plan.Left[]; taken: Set<string> }>();
    const read = await inBatches(rows, AT_ONCE, async (row) => {
        // One that stopped since the list was read is no longer there to bring.
        const whole = found.safeParse(await driver.inspectWhole(row.id).catch(() => null));
        if (!whole.success) return null;
        const described = image.safeParse(await driver.imageWhole(whole.data.Image ?? "").catch(() => null));
        const defaults = described.success ? described.data : null;
        const labels = whole.data.Config.Labels ?? {};
        const at = await mountsOf(ports, row.name, whole.data.Mounts);
        const part = portainer.partOfContainer(row.id, { ...whole.data, Mounts: at.mounts }, defaults, null);
        const variables = await secretsFromFiles(ports, row.name, part.variables ?? {});
        return { row, whole: whole.data, defaults, labels, at, part, variables };
    });
    for (const one of read) {
        if (!one || one.labels[ONE_OFF_LABEL] === "True") continue;
        const { row, labels, part } = one;
        const project = labels[PROJECT_LABEL] || labels[STACK_LABEL] || "";
        const inStack = labels[STACK_SERVICE_LABEL]?.replace(`${labels[STACK_LABEL]}_`, "");
        const service = labels[SERVICE_LABEL] || inStack || row.name;
        const own = projects.get(project) ?? { name: project || loose, parts: [], left: [], taken: new Set() };
        projects.set(project, own);
        // Several copies of one service are one service.
        if (own.taken.has(service)) continue;
        own.taken.add(service);
        // An image that no registry gave cannot be fetched again.
        if (labels[BUILT_LABEL] || (one.defaults && (one.defaults.RepoDigests ?? []).length === 0)) {
            own.left.push({ name: service, reason: "builtThere", detail: "" });
            continue;
        }
        const variables = one.defaults
            ? one.variables
            : Object.fromEntries(Object.entries(one.variables).filter(([key]) => !EVERY_IMAGE.has(key)));
        const whole: plan.Part = {
            ...part,
            name: service,
            variables,
            files: one.at.files,
            aliases: [...new Set([service, ...(part.aliases ?? [])])]
        };
        own.parts.push(whole);
        seen.set(row.id, {
            name: row.name,
            part: whole,
            volumes: one.at.volumes,
            given: new Map(
                (one.whole.Config.Env ?? []).map((entry): [string, string] => {
                    const cut = entry.indexOf("=");
                    return cut < 0 ? [entry, ""] : [entry.slice(0, cut), entry.slice(cut + 1)];
                })
            )
        });
    }
    const made = plan.readPlan(
        [...projects].map(([id, own]) => ({
            id: `project-${id}`,
            name: own.name,
            environments: [{ name: "production", parts: own.parts, left: own.left }]
        })),
        values
    );
    return {
        ...made,
        projects: await inBatches(made.projects, 1, async (project) => ({
            ...project,
            environments: await inBatches(project.environments, 1, async (environment) => ({
                ...environment,
                services: environment.services.map((service) => {
                    const from = seen.get(service.id);
                    return from ? { ...service, held: { container: from.name, volumes: from.volumes } } : service;
                }),
                databases: await inBatches(environment.databases, AT_ONCE, async (database) => {
                    const from = seen.get(database.id);
                    return from ? withData(ports, database, from) : database;
                })
            }))
        }))
    };
}
