/**
 * Coolify, by its REST API (`openapi.json` in coollabsio/coolify): projects and
 * their environments, and the applications, services and databases in each.
 *
 * A token that may not read what is sensitive still lists everything, with the
 * values left out; the plan says so instead of bringing empty variables.
 */

import { z } from "zod";
import type { ManagedEngine } from "@polaris/core";
import { count, flag, platformClient, rows, text, type ClientOptions, type PlatformClient } from "./http";
import * as plan from "./plan";

const project = z.object({ uuid: z.string(), name: z.string() });
const projectDetail = z.object({ environments: rows(z.object({ id: z.number(), name: z.string() })) });
const resource = z.object({ uuid: z.string(), name: z.string(), environment_id: count });
const application = resource.extend({
    git_repository: text,
    git_branch: text,
    build_pack: text,
    fqdn: text,
    ports_exposes: text,
    docker_registry_image_name: text,
    docker_registry_image_tag: text,
    base_directory: text,
    dockerfile: text,
    dockerfile_location: text,
    dockerfile_target_build: text,
    install_command: text,
    build_command: text,
    start_command: text,
    custom_network_aliases: text,
    limits_memory: text,
    limits_cpus: text,
    docker_compose_raw: text,
    docker_compose_domains: z.unknown()
});
const service = resource.extend({
    docker_compose_raw: text,
    applications: rows(z.object({ name: z.string(), fqdn: text }))
});
const database = resource.extend({
    database_type: text,
    type: text,
    image: text,
    is_public: flag,
    public_port: count,
    internal_db_url: text,
    external_db_url: text
});
const variable = z.object({
    key: z.string().min(1),
    value: text,
    real_value: text,
    is_preview: flag,
    is_literal: flag,
    is_multiline: flag,
    is_shown_once: flag
});

const ENGINES: Readonly<Record<string, ManagedEngine>> = {
    postgresql: "postgres",
    postgres: "postgres",
    mysql: "mysql",
    mariadb: "mariadb",
    mongodb: "mongo",
    redis: "redis",
    // Both speak Redis, and an application cannot tell.
    keydb: "redis",
    dragonfly: "redis"
};

/** What a variable holds. One that points at a shared value (`{{team.X}}`) is
 *  taken as Coolify resolves it, which it writes quoted for a shell. */
export function variableValue(row: z.output<typeof variable>): string | null {
    if (row.value !== null && !row.value.includes("{{")) return row.value;
    if (row.real_value === null) return row.value;
    const quoted = /^'([\s\S]*)'$/.exec(row.real_value)?.[1];
    return quoted === undefined ? row.real_value : quoted.replace(/'\\''/g, "'");
}

/** What a limit says; "0" there means none. */
const limit = (value: string | null): string | null => (value && !/^0[a-z]*$/i.test(value) ? value : null);

function codeOf(app: z.output<typeof application>): plan.CodeSource | null {
    const url = plan.repositoryAddress(app.git_repository);
    if (!url) return null;
    return {
        url,
        branch: app.git_branch || "main",
        directory: plan.folderOf(app.base_directory),
        dockerfile: app.build_pack === "dockerfile" ? plan.folderOf(app.dockerfile_location) || "Dockerfile" : null,
        ...(app.dockerfile_target_build ? { target: app.dockerfile_target_build } : {}),
        ...(app.install_command ? { install: app.install_command } : {}),
        ...(app.build_command ? { build: app.build_command } : {}),
        ...(app.start_command ? { start: app.start_command } : {})
    };
}

/** `{ "web": { "domain": "https://..." } }`, as text or already read. */
function composeDomains(value: unknown): Record<string, string[]> {
    let read = value;
    if (typeof read === "string")
        try {
            read = JSON.parse(read);
        } catch {
            return {};
        }
    if (!read || typeof read !== "object") return {};
    return Object.fromEntries(
        Object.entries(read).map(([name, entry]) => [
            name,
            plan.hostnames([(entry as { domain?: unknown } | null)?.domain as string | null])
        ])
    );
}

function databaseFrom(row: z.output<typeof database>, host: string): plan.PlatformDatabase | null {
    const kind = (row.database_type ?? row.type ?? "").replace(/^standalone-/, "").toLowerCase();
    const engine = Object.hasOwn(ENGINES, kind) ? ENGINES[kind] : undefined;
    if (!engine) return null;
    let own: { username: string | null; password: string | null; database: string | null; port: number | null } = {
        username: null,
        password: null,
        database: null,
        port: null
    };
    try {
        const url = new URL(row.internal_db_url ?? "");
        own = {
            username: decodeURIComponent(url.username) || null,
            password: decodeURIComponent(url.password) || null,
            database: decodeURIComponent(url.pathname.slice(1)) || null,
            port: Number(url.port) || null
        };
    } catch {
        // A token that may not read it gets none; the database is still brought, empty.
    }
    const usual = { postgres: 5432, mysql: 3306, mariadb: 3306, mongo: 27017, redis: 6379 } as Record<string, number>;
    return {
        id: row.uuid,
        name: row.name,
        engine,
        version: kind === engine || kind.startsWith(engine) ? plan.versionOf(row.image) : null,
        username: engine === "redis" ? null : own.username,
        password: own.password,
        database: engine === "redis" ? null : own.database,
        port: own.port ?? (usual[engine] as number),
        url:
            row.is_public && row.external_db_url
                ? row.external_db_url
                : row.is_public && row.public_port && own.password
                  ? plan.connectionUrl(engine, { ...own, host, port: row.public_port })
                  : null,
        aliases: [row.uuid],
        group: null,
        groupAliases: []
    };
}

export async function readCoolify(
    base: string,
    token: string,
    values: Readonly<Record<string, string>>,
    reach: Pick<ClientOptions, "allowPrivate">
): Promise<plan.PlatformPlan> {
    const client: PlatformClient = platformClient(`${base}/api/v1`, {
        ...reach,
        headers: { Authorization: `Bearer ${token}` }
    });
    const [projects, applications, services, databases] = await Promise.all([
        client.get("/projects", rows(project)),
        client.get("/applications", rows(application)),
        client.maybe("/services", rows(service)),
        client.maybe("/databases", rows(database))
    ]);
    let hidden = false;
    const variablesAt = async (path: string): Promise<Record<string, string>> => {
        const list = (await client.maybe(`${path}/envs`, rows(variable))) ?? [];
        const out: Record<string, string> = {};
        for (const row of list) {
            if (row.is_preview) continue;
            const value = variableValue(row);
            if (value === null) hidden = true;
            else out[row.key] = value;
        }
        return out;
    };
    const host = new URL(base).hostname;

    const parts = new Map<number, plan.Part[]>();
    const composes = new Map<number, plan.ComposePart[]>();
    const found = new Map<number, plan.PlatformDatabase[]>();
    const left = new Map<number, plan.Left[]>();
    const put = <T>(map: Map<number, T[]>, at: number, value: T) => map.set(at, [...(map.get(at) ?? []), value]);

    await Promise.all(
        applications.map(async (app) => {
            const at = app.environment_id ?? -1;
            const code = codeOf(app);
            if (app.build_pack === "dockercompose") {
                if (!app.docker_compose_raw)
                    return put(left, at, { name: app.name, reason: "composeInRepository", detail: code?.url ?? "" });
                return put(composes, at, {
                    id: app.uuid,
                    name: app.name,
                    text: app.docker_compose_raw,
                    values: await variablesAt(`/applications/${app.uuid}`),
                    repository: code,
                    domains: composeDomains(app.docker_compose_domains),
                    aliases: (name) => [`${name}-${app.uuid}`]
                });
            }
            const image =
                app.build_pack === "dockerimage" && app.docker_registry_image_name
                    ? `${app.docker_registry_image_name}${
                          (app.docker_registry_image_tag ?? "").startsWith("sha256") ? "@" : ":"
                      }${app.docker_registry_image_tag || "latest"}`
                    : null;
            if (!image && !code)
                return put(left, at, {
                    name: app.name,
                    reason: app.dockerfile ? "builtThere" : "noSource",
                    detail: ""
                });
            const variables = await variablesAt(`/applications/${app.uuid}`);
            put(parts, at, {
                id: app.uuid,
                name: app.name,
                compose: {
                    ...(image ? { image } : {}),
                    ...(app.ports_exposes ? { expose: app.ports_exposes.split(",").map((port) => port.trim()) } : {}),
                    ...(limit(app.limits_memory) ? { mem_limit: app.limits_memory } : {}),
                    ...(limit(app.limits_cpus) ? { cpus: app.limits_cpus } : {})
                },
                variables,
                code: image ? null : code,
                domains: plan.hostnames([app.fqdn]),
                aliases: [app.uuid, ...(app.custom_network_aliases ?? "").split(",").map((name) => name.trim()).filter(Boolean)]
            });
        })
    );
    await Promise.all(
        (services ?? []).map(async (row) => {
            const at = row.environment_id ?? -1;
            if (!row.docker_compose_raw)
                return put(left, at, { name: row.name, reason: "composeFile", detail: "" });
            put(composes, at, {
                id: row.uuid,
                name: row.name,
                text: row.docker_compose_raw,
                values: await variablesAt(`/services/${row.uuid}`),
                domains: Object.fromEntries(row.applications.map((app) => [app.name, plan.hostnames([app.fqdn])])),
                aliases: (name) => [`${name}-${row.uuid}`]
            });
        })
    );
    for (const row of databases ?? []) {
        const read = databaseFrom(row, host);
        const at = row.environment_id ?? -1;
        if (!read) put(left, at, { name: row.name, reason: "engine", detail: row.database_type ?? row.type ?? "" });
        else {
            if (!row.internal_db_url) hidden = true;
            put(found, at, read);
        }
    }

    const details = await Promise.all(
        projects.map(async (row) => ({
            ...row,
            environments: (await client.get(`/projects/${encodeURIComponent(row.uuid)}`, projectDetail)).environments
        }))
    );
    return plan.readPlan(
        details.map((row) => ({
            id: row.uuid,
            name: row.name,
            environments: row.environments.map(({ id, name }) => ({
                name,
                parts: parts.get(id) ?? [],
                composes: composes.get(id) ?? [],
                databases: found.get(id) ?? [],
                left: left.get(id) ?? []
            }))
        })),
        values,
        hidden
    );
}
