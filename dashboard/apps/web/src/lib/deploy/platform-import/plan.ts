/**
 * What another platform runs, in the shape Polaris makes services from.
 *
 * Every reader here (Coolify, Dokploy, CapRover, Portainer, Kubernetes, Kamal)
 * answers the same plan, and each service in it goes through the reading a
 * Compose file gets (`stack-file.ts`), so ports, volumes, commands, limits and
 * the names that cannot be used follow one set of rules wherever they come from.
 *
 * Pure: no network and no database.
 */

import { parse } from "yaml";
import { MANAGED_ENGINE_INFO, type ManagedEngine } from "@polaris/core";
import { readStack, StackFileError, type StackPlan, type StackService } from "../stack-file";

export const PLATFORMS = [
    "coolify",
    "dokploy",
    "caprover",
    "portainer",
    "kubernetes",
    "kamal",
    "containers"
] as const;
export type PlatformKind = (typeof PLATFORMS)[number];

/** Where a service is built from, when it is built. */
export interface CodeSource {
    readonly url: string;
    readonly branch: string;
    /** From the top of the repository, "" for the whole of it. */
    readonly directory: string;
    /** From `directory`; null lets the code itself say how it is built. */
    readonly dockerfile: string | null;
    readonly target?: string;
    readonly args?: Readonly<Record<string, string>>;
    readonly install?: string;
    readonly build?: string;
    readonly start?: string;
}

/** Where a service's files are, when it already runs on the server it is brought
 *  to: by the path each is mounted at, the volume's name on that machine, or null
 *  for a folder of the machine itself. */
export interface HeldFiles {
    readonly container: string;
    readonly volumes: Readonly<Record<string, string | null>>;
}

/** The container a database's data is read out of, with the account to read it. */
export interface HeldData {
    readonly container: string;
    readonly database: string;
    readonly username: string;
    readonly password: string;
}

export interface PlatformService extends Omit<StackService, "build"> {
    /** Unique in the whole plan. */
    readonly id: string;
    readonly code: CodeSource | null;
    readonly domains: readonly string[];
    /** The names others reach it by there: everywhere, and within its own set. */
    readonly aliases: readonly string[];
    readonly group: string | null;
    readonly groupAliases: readonly string[];
    /** Where a caller's port differs from the one it listens on. */
    readonly portMap: Readonly<Record<number, number>>;
    readonly held?: HeldFiles;
}

export interface PlatformDatabase {
    readonly id: string;
    readonly name: string;
    readonly engine: ManagedEngine;
    /** Digits of the version it runs, null for whatever Polaris uses. */
    readonly version: string | null;
    readonly database: string | null;
    readonly username: string | null;
    readonly password: string | null;
    readonly port: number;
    /** A connection string its data can be copied from, when it is published. */
    readonly url: string | null;
    readonly held?: HeldData;
    /** Other databases in the same engine, which are not brought. */
    readonly others?: readonly string[];
    readonly aliases: readonly string[];
    readonly group: string | null;
    readonly groupAliases: readonly string[];
}

/** Why something there stays there. */
export type LeftReason =
    | "engine"
    | "composeInRepository"
    | "composeFile"
    | "builtThere"
    | "noSource"
    | "job"
    | "unsupported";
export interface Left {
    readonly name: string;
    readonly reason: LeftReason;
    readonly detail: string;
}

export interface PlatformEnvironment {
    readonly name: string;
    readonly services: readonly PlatformService[];
    readonly databases: readonly PlatformDatabase[];
    readonly left: readonly Left[];
}

export interface PlatformProject {
    readonly id: string;
    readonly name: string;
    readonly environments: readonly PlatformEnvironment[];
}

export interface PlatformPlan {
    readonly projects: readonly PlatformProject[];
    /** Values the platform did not give, to be typed. */
    readonly needs: StackPlan["needs"];
    /** The key may list the variables and not read what they hold. */
    readonly valuesHidden: boolean;
}

type Json = Record<string, unknown>;

/** One thing a platform runs, before it is read. `compose` is a Compose service
 *  whose texts are literal: a `$` in them is a dollar. */
export interface Part {
    readonly id: string;
    readonly name: string;
    readonly compose: Json;
    readonly variables?: Readonly<Record<string, string>>;
    /** Variables whose value has to be asked for. */
    readonly secrets?: readonly string[];
    readonly files?: readonly { readonly path: string; readonly content: string }[];
    readonly code?: CodeSource | null;
    readonly domains?: readonly string[];
    readonly aliases?: readonly string[];
    readonly group?: string | null;
    readonly groupAliases?: readonly string[];
    readonly portMap?: Readonly<Record<number, number>>;
    /** Where its published database port answers, for one that is a database. */
    readonly published?: { readonly host: string; readonly port: number } | null;
}

/** A whole Compose file a platform holds. */
export interface ComposePart {
    readonly id: string;
    readonly name: string;
    readonly text: string;
    readonly values: Readonly<Record<string, string>>;
    /** Set when its `build:` folders are in a repository. */
    readonly repository?: { readonly url: string; readonly branch: string; readonly directory: string } | null;
    /** By service in the file. */
    readonly domains?: Readonly<Record<string, readonly string[]>>;
    readonly aliases?: (service: string) => readonly string[];
}

export interface EnvironmentInput {
    readonly name: string;
    readonly parts?: readonly Part[];
    readonly composes?: readonly ComposePart[];
    readonly databases?: readonly PlatformDatabase[];
    readonly left?: readonly Left[];
}

const literal = (value: unknown): unknown =>
    typeof value === "string"
        ? value.replace(/\$/g, "$$$$")
        : Array.isArray(value)
          ? value.map(literal)
          : value && typeof value === "object"
            ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, literal(entry)]))
            : value;

/** Names a host answers to only where it is, or that the old platform made up. */
const GENERATED =
    /(^|\.)(sslip\.io|nip\.io|xip\.io|traefik\.me|localhost|local|internal|lan|home\.arpa)$/i;
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;

/** The public names in a list of addresses, without the ones the platform made. */
export function hostnames(values: readonly (string | null | undefined)[]): string[] {
    const out = new Set<string>();
    for (const value of values)
        for (const entry of (value ?? "").split(/[,\s]+/)) {
            const host = entry
                .trim()
                .replace(/^[a-z]+:\/\//i, "")
                .replace(/[/?#].*$/, "")
                .replace(/:\d+$/, "")
                .toLowerCase();
            if (HOSTNAME.test(host) && !GENERATED.test(host)) out.add(host);
        }
    return [...out];
}

/** `owner/app`, `git@host:owner/app.git` and web addresses, as an https one. */
export function repositoryAddress(value: string | null | undefined, host = "https://github.com"): string | null {
    const text = value?.trim() ?? "";
    if (!text) return null;
    const ssh = /^(?:ssh:\/\/)?(?:[\w.-]+)@([\w.-]+)(?::\d+)?[:/](.+)$/.exec(text);
    const plain = ssh ? `https://${ssh[1]}/${ssh[2]}` : text;
    const full = /^https?:\/\//i.test(plain)
        ? plain
        : /^[\w-]+(\.[\w-]+)+\/.+/.test(plain)
          ? `https://${plain}`
          : /^[\w.-]+\/[\w./-]+$/.test(plain)
            ? `${host.replace(/\/+$/, "")}/${plain}`
            : null;
    if (!full) return null;
    try {
        const url = new URL(full);
        const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
        // An account in the address is a password that is not carried over.
        return path.split("/").filter(Boolean).length >= 2 ? `${url.origin}${path}` : null;
    } catch {
        return null;
    }
}

/** A folder of a repository, without the slashes around it. */
export const folderOf = (value: string | null | undefined): string =>
    (value ?? "")
        .split("/")
        .filter((part) => part && part !== "." && part !== "..")
        .join("/");

/* -------------------------------------------------------------------------- */
/* Databases                                                                   */
/* -------------------------------------------------------------------------- */

/** The engines' own images. An image that adds to one - an extension, another
 *  vendor's layout - stays a container, since a plain engine would lack it. */
const ENGINE_IMAGES: Readonly<Record<string, ManagedEngine>> = {
    postgres: "postgres",
    mysql: "mysql",
    mariadb: "mariadb",
    mongo: "mongo",
    redis: "redis"
};
export const SCHEMES: Readonly<Record<string, string>> = {
    postgres: "postgresql",
    mysql: "mysql",
    mariadb: "mysql",
    mongo: "mongodb",
    redis: "redis"
};

/** The version an image's tag says, as far as its numbers go. */
export function versionOf(image: string | null | undefined): string | null {
    const tag = /:([^/@]+)(?:@.*)?$/.exec(image ?? "")?.[1] ?? "";
    return /^v?(\d+(?:\.\d+)*)/.exec(tag)?.[1] ?? null;
}

function engineOf(image: string | null): ManagedEngine | null {
    const name = (image ?? "").replace(/@.*$/, "").replace(/:[^/]*$/, "").toLowerCase();
    const plain = name.replace(/^(index\.)?docker\.io\//, "").replace(/^library\//, "");
    return Object.hasOwn(ENGINE_IMAGES, plain) ? (ENGINE_IMAGES[plain] as ManagedEngine) : null;
}

/** A connection string, with every part encoded for one. */
export function connectionUrl(
    engine: ManagedEngine,
    at: { host: string; port: number; username: string | null; password: string | null; database: string | null }
): string {
    const user = at.username && engine !== "redis" ? encodeURIComponent(at.username) : "";
    const account = at.password
        ? `${user}:${encodeURIComponent(at.password)}@`
        : user
          ? `${user}@`
          : "";
    const host = at.host.includes(":") ? `[${at.host}]` : at.host;
    const tail = engine === "mongo" && at.username ? "?authSource=admin" : "";
    return `${SCHEMES[engine]}://${account}${host}:${at.port}/${encodeURIComponent(at.database ?? "")}${tail}`;
}

/** A container of an engine's own image, as a database. */
function databaseOf(service: PlatformService, part: Part | null): PlatformDatabase | null {
    const engine = service.code ? null : engineOf(service.image);
    if (!engine) return null;
    const env = new Map(service.variables.map((entry) => [entry.key, entry.value]));
    const first = (...keys: string[]) => keys.map((key) => env.get(key)).find(Boolean) ?? null;
    const command = [...(service.entrypoint ?? []), ...(service.command ?? [])];
    const flag = command.findIndex((word) => word.includes("--requirepass"));
    const inline = /--requirepass[= ]+["']?([^\s"']+)/.exec(command[flag] ?? "")?.[1];
    const own =
        engine === "postgres"
            ? {
                  username: first("POSTGRES_USER") ?? "postgres",
                  password: first("POSTGRES_PASSWORD"),
                  database: first("POSTGRES_DB", "POSTGRES_USER") ?? "postgres"
              }
            : engine === "mongo"
              ? {
                    username: first("MONGO_INITDB_ROOT_USERNAME"),
                    password: first("MONGO_INITDB_ROOT_PASSWORD"),
                    database: first("MONGO_INITDB_DATABASE")
                }
              : engine === "redis"
                ? {
                      username: null,
                      password: inline ?? (flag >= 0 ? (command[flag + 1] ?? null) : null),
                      database: null
                  }
                : {
                      username: first("MYSQL_USER", "MARIADB_USER") ?? "root",
                      password:
                          first("MYSQL_USER", "MARIADB_USER") === null
                              ? first("MYSQL_ROOT_PASSWORD", "MARIADB_ROOT_PASSWORD")
                              : first("MYSQL_PASSWORD", "MARIADB_PASSWORD"),
                      database: first("MYSQL_DATABASE", "MARIADB_DATABASE")
                  };
    const port = MANAGED_ENGINE_INFO[engine].port;
    return {
        id: service.id,
        name: service.name,
        engine,
        version: versionOf(service.image),
        ...own,
        port,
        url:
            part?.published && (engine === "redis" || own.database)
                ? connectionUrl(engine, { ...own, ...part.published })
                : null,
        aliases: service.aliases,
        group: service.group,
        groupAliases: service.groupAliases
    };
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

export interface Reading {
    readonly values: Readonly<Record<string, string>>;
    readonly needs: Map<string, boolean>;
}

const PLACEHOLDER_IMAGE = "built-from-source";

function readPart(part: Part, reading: Reading): PlatformService | null {
    const secrets = Object.fromEntries((part.secrets ?? []).map((key) => [key, `\${${key}}`]));
    const compose = {
        ...(literal(part.compose) as Json),
        ...(part.code ? { image: PLACEHOLDER_IMAGE } : {}),
        environment: { ...(literal(part.variables ?? {}) as Json), ...secrets }
    };
    const plan = readStack({
        text: JSON.stringify({ services: { [part.name]: compose } }),
        directory: null,
        values: reading.values
    });
    for (const need of plan.needs) reading.needs.set(need.key, need.secret);
    const read = plan.services[0];
    if (!read) return null;
    const { build: _build, ...service } = read;
    const domains = part.domains ?? [];
    return {
        ...service,
        id: part.id,
        image: part.code ? null : service.image,
        code: part.code ?? null,
        domains,
        web: service.web || domains.length > 0,
        files: [...service.files, ...(part.files ?? [])],
        aliases: part.aliases ?? [],
        group: part.group ?? null,
        groupAliases: part.groupAliases ?? [],
        portMap: part.portMap ?? {}
    };
}

function readCompose(part: ComposePart, reading: Reading): PlatformService[] {
    const plan = readStack({
        text: part.text,
        directory: part.repository ? part.repository.directory : null,
        values: { ...part.values, ...reading.values }
    });
    for (const need of plan.needs) reading.needs.set(need.key, need.secret);
    return plan.services.map(({ build, ...service }) => {
        const domains = part.domains?.[service.key] ?? [];
        return {
            ...service,
            id: `${part.id}/${service.key}`,
            image: build ? null : service.image,
            code:
                build && part.repository
                    ? { url: part.repository.url, branch: part.repository.branch, ...build }
                    : null,
            domains,
            web: service.web || domains.length > 0,
            aliases: part.aliases?.(service.key) ?? [],
            group: part.id,
            groupAliases: [service.key],
            portMap: {}
        };
    });
}

/** The labels of each service in a Compose file, for the platforms whose own
 *  proxy reads its addresses from them. */
export function serviceLabels(text: string): [string, Record<string, string>][] {
    let file: unknown;
    try {
        file = parse(text, { merge: true });
    } catch {
        return [];
    }
    const services = (file as { services?: unknown } | null)?.services;
    if (!services || typeof services !== "object") return [];
    return Object.entries(services).map(([name, service]) => {
        const read = service as { labels?: unknown; deploy?: { labels?: unknown } | null } | null;
        const labels = [read?.labels, read?.deploy?.labels].flatMap((given): [string, string][] =>
            Array.isArray(given)
                ? given.map((line) => {
                      const text = String(line);
                      const at = text.indexOf("=");
                      return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
                  })
                : given && typeof given === "object"
                  ? Object.entries(given).map(([key, value]) => [key, String(value)])
                  : []
        );
        return [name, Object.fromEntries(labels)];
    });
}

const slug = (text: string): string =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

/** One environment, read: what is a database told from what is a service, and no
 *  two of them under one name. */
export function readEnvironment(input: EnvironmentInput, reading: Reading): PlatformEnvironment {
    const services: PlatformService[] = [];
    const databases: PlatformDatabase[] = [...(input.databases ?? [])];
    const left: Left[] = [...(input.left ?? [])];
    const sets = new Map((input.composes ?? []).map((part) => [part.id, slug(part.name)]));
    const place = (service: PlatformService, part: Part | null) => {
        const database = databaseOf(service, part);
        if (database) databases.push(database);
        else services.push(service);
    };
    for (const part of input.parts ?? [])
        try {
            const service = readPart(part, reading);
            if (service) place(service, part);
        } catch (error) {
            if (!(error instanceof StackFileError)) throw error;
            left.push({ name: part.name, reason: "unsupported", detail: "" });
        }
    for (const part of input.composes ?? [])
        try {
            for (const service of readCompose(part, reading)) place(service, null);
        } catch (error) {
            if (!(error instanceof StackFileError)) throw error;
            left.push({ name: part.name, reason: "composeFile", detail: "" });
        }

    const used = new Set<string>();
    const unique = (name: string, group: string | null): string => {
        const base = slug(name) || "service";
        const prefixed = group ? `${sets.get(group) ?? slug(group)}-${base}` : base;
        for (let at = 0; ; at += 1) {
            const wanted = at === 0 ? base : at === 1 && group ? prefixed : `${prefixed}-${at + 1}`;
            if (used.has(wanted)) continue;
            used.add(wanted);
            return wanted;
        }
    };
    return {
        name: input.name,
        databases: databases.map((entry) => ({ ...entry, name: unique(entry.name, entry.group) })),
        services: services.map((entry) => ({ ...entry, name: unique(entry.name, entry.group) })),
        left
    };
}

export function readPlan(
    projects: readonly {
        readonly id: string;
        readonly name: string;
        readonly environments: readonly EnvironmentInput[];
    }[],
    values: Readonly<Record<string, string>>,
    valuesHidden = false
): PlatformPlan {
    const reading: Reading = { values, needs: new Map() };
    const read = projects
        .map((project) => ({
            id: project.id,
            name: project.name,
            environments: project.environments
                .map((environment) => readEnvironment(environment, reading))
                .filter((environment) =>
                    [environment.services, environment.databases, environment.left].some((list) => list.length > 0)
                )
        }))
        .filter((project) => project.environments.length > 0);
    return {
        projects: read,
        needs: [...reading.needs].map(([key, secret]) => ({ key, secret })),
        valuesHidden
    };
}
