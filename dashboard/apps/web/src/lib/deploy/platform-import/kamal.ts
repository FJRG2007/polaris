/**
 * Kamal keeps what it deploys in the repository itself, in `config/deploy.yml`
 * (kamal-deploy.org/docs/configuration): the app, a service per role, and the
 * accessories beside it. Secrets are only named there, so they are asked for.
 *
 * Pure: the file's text in, the plan out.
 */

import { z } from "zod";
import { parse } from "yaml";
import * as plan from "./plan";
import * as http from "./http";
import { secretName, splitCommand } from "../stack-file";

export const KAMAL_FILES = ["config/deploy.yml", "config/deploy.yaml"] as const;

const environment = z
    .union([
        z.object({ clear: z.record(http.text).nullish(), secret: z.array(z.string()).nullish() }).strict(),
        z.record(http.text)
    ])
    .nullish()
    .catch(null);
const proxy = z
    .union([z.boolean(), z.object({ host: http.text, hosts: z.array(z.string()).nullish(), app_port: http.count })])
    .nullish()
    .catch(null);
const role = z.union([
    z.array(z.unknown()).transform(() => ({ cmd: null, env: null, proxy: null })),
    z.object({ cmd: http.text, env: environment, proxy })
]);
const file = z.object({
    service: z.string().min(1),
    image: http.text,
    servers: z
        .union([z.array(z.unknown()).transform(() => ({})), z.record(role)])
        .nullish()
        .catch(null),
    primary_role: http.text,
    proxy,
    env: environment,
    volumes: z.array(z.string()).nullish(),
    builder: z
        .object({ dockerfile: http.text, context: http.text, target: http.text, args: z.record(http.text).nullish() })
        .nullish()
        .catch(null),
    accessories: z
        .record(
            z.object({
                image: http.text,
                host: http.text,
                port: http.text,
                cmd: http.text,
                env: environment,
                volumes: z.array(z.string()).nullish(),
                directories: z.array(z.unknown()).nullish()
            })
        )
        .nullish()
        .catch(null)
});
type Environment = z.output<typeof environment>;

/** `<%= ENV["NAME"] %>` and `ENV.fetch("NAME")` become a value to ask for; any
 *  other Ruby would have to be run, so the file is refused. */
function withoutRuby(text: string): string {
    const filled = text.replace(
        /<%=\s*ENV(?:\.fetch\(\s*|\[)["'](\w+)["'](?:\s*,\s*[^)]*)?[\])]\s*%>/g,
        (_all, name: string) => `__ask_${name}__`
    );
    if (/<%/.test(filled)) throw new http.PlatformRefusal("configFile");
    return filled;
}

/** Every text of the file with what was asked for in its place. */
function answered(value: unknown, answer: (name: string) => string): unknown {
    if (typeof value === "string") return value.replace(/__ask_(\w+?)__/g, (_all, name: string) => answer(name));
    if (Array.isArray(value)) return value.map((entry) => answered(entry, answer));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, answered(entry, answer)]));
}

function variablesOf(...given: readonly Environment[]): { variables: Record<string, string>; secrets: string[] } {
    const variables: Record<string, string> = {};
    const secrets = new Set<string>();
    for (const entry of given) {
        if (!entry) continue;
        const split = "clear" in entry || "secret" in entry;
        const clear = (split ? (entry.clear ?? {}) : entry) as Record<string, string | null>;
        for (const [key, value] of Object.entries(clear)) {
            variables[key] = value ?? "";
            secrets.delete(key);
        }
        for (const name of split ? ((entry.secret as string[] | null | undefined) ?? []) : []) {
            // `DB_PASSWORD:MAIN_DB_PASSWORD` gives it another name inside.
            const key = name.split(":")[0] as string;
            delete variables[key];
            secrets.add(key);
        }
    }
    return { variables, secrets: [...secrets] };
}

const hostsOf = (value: z.output<typeof proxy>): string[] =>
    value && typeof value === "object" ? plan.hostnames([value.host, ...(value.hosts ?? [])]) : [];

export function readKamal(
    text: string,
    repository: { readonly url: string; readonly branch: string },
    values: Readonly<Record<string, string>>
): plan.PlatformPlan {
    let raw: unknown;
    try {
        raw = parse(withoutRuby(text), { merge: true });
    } catch (error) {
        throw error instanceof http.PlatformRefusal ? error : new http.PlatformRefusal("configFile");
    }
    const missing = new Set<string>();
    const read = file.safeParse(
        answered(raw, (name) => {
            if (!Object.hasOwn(values, name)) missing.add(name);
            return values[name] ?? "";
        })
    );
    if (!read.success) throw new http.PlatformRefusal("configFile");
    const config = read.data;
    const roles = Object.entries(config.servers ?? {}) as [string, z.output<typeof role>][];
    if (roles.length === 0) roles.push(["web", { cmd: null, env: null, proxy: null }]);
    const primary = config.primary_role ?? (roles.some(([name]) => name === "web") ? "web" : roles[0]?.[0]);
    const builder = config.builder;
    const code: plan.CodeSource = {
        url: repository.url,
        branch: repository.branch,
        directory: /^(https?|git|ssh):|^git@/.test(builder?.context ?? "") ? "" : plan.folderOf(builder?.context),
        dockerfile: plan.folderOf(builder?.dockerfile) || "Dockerfile",
        ...(builder?.target ? { target: builder.target } : {}),
        ...(builder?.args
            ? { args: Object.fromEntries(Object.entries(builder.args).map(([key, value]) => [key, value ?? ""])) }
            : {})
    };
    const parts: plan.Part[] = roles.map(([name, entry]) => {
        const main = name === primary;
        const own = entry.proxy ?? (main ? config.proxy : null);
        const served = main || (own !== null && own !== false);
        const port = (typeof own === "object" ? own?.app_port : null) ??
            (typeof config.proxy === "object" ? config.proxy?.app_port : null) ?? 80;
        return {
            id: `role-${name}`,
            name: main ? config.service : `${config.service}-${name}`,
            compose: {
                ...(served ? { expose: [port] } : {}),
                volumes: config.volumes ?? [],
                ...(entry.cmd ? { command: splitCommand(entry.cmd) } : {})
            },
            ...variablesOf(config.env, entry.env),
            code,
            domains: served ? [...new Set([...hostsOf(own), ...(main ? hostsOf(config.proxy) : [])])] : [],
            aliases: []
        };
    });
    for (const [name, entry] of Object.entries(config.accessories ?? {}))
        parts.push({
            id: `accessory-${name}`,
            name,
            compose: {
                image: entry.image,
                ...(entry.port ? { expose: [entry.port.split(":").at(-1)] } : {}),
                volumes: [
                    ...(entry.volumes ?? []),
                    ...(entry.directories ?? []).flatMap((line) => {
                        const at = typeof line === "string" ? line.split(":")[1] : undefined;
                        return at ? [`${name}-${at.split("/").filter(Boolean).at(-1) ?? "data"}:${at}`] : [];
                    })
                ],
                ...(entry.cmd ? { command: splitCommand(entry.cmd) } : {})
            },
            ...variablesOf(entry.env),
            // Named after both, and reached at the machine's address when it says so.
            aliases: [`${config.service}-${name}`, ...(entry.host ? [entry.host] : [])]
        });
    const made = plan.readPlan(
        [{ id: config.service, name: config.service, environments: [{ name: "production", parts }] }],
        values
    );
    const known = new Set(made.needs.map((need) => need.key));
    return {
        ...made,
        needs: [
            ...made.needs,
            ...[...missing].filter((key) => !known.has(key)).map((key) => ({ key, secret: secretName(key) }))
        ]
    };
}
