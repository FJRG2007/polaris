/**
 * Portainer, by its API (docs.portainer.io/api/docs): each stack by its Compose
 * file, and the containers nobody put in one by what the engine says of them.
 * A stack is a project; the loose containers of a machine are one more.
 */

import { z } from "zod";
import * as plan from "./plan";
import * as http from "./http";

const endpoint = z.object({ Id: z.number(), Name: z.string(), Status: http.count, URL: http.text, PublicURL: http.text });
const stack = z.object({
    Id: z.number(),
    Name: z.string(),
    Type: http.count,
    EndpointId: http.count,
    Env: http.rows(z.object({ name: z.string().min(1), value: z.string().catch("") }))
});
/** Its own number for a stack that is Kubernetes manifests. */
const KUBERNETES_STACK = 3;
const container = z.object({
    Id: z.string(),
    Names: z.array(z.string()).nullish(),
    Image: http.text,
    Labels: z.record(z.string()).nullish().catch(null)
});
const words = z.union([z.array(z.string()), z.string().transform((one) => [one])]).nullish().catch(null);
export const inspected = z.object({
    Name: http.text,
    Config: z.object({
        Image: http.text,
        Env: z.array(z.string()).nullish(),
        Cmd: words,
        Entrypoint: words,
        ExposedPorts: z.record(z.unknown()).nullish(),
        Labels: z.record(z.string()).nullish(),
        Healthcheck: z.object({ Test: z.array(z.string()).nullish() }).nullish().catch(null)
    }),
    HostConfig: z
        .object({
            PortBindings: z.record(http.rows(z.object({ HostIp: http.text, HostPort: http.text }))).nullish().catch(null),
            RestartPolicy: z.object({ Name: http.text, MaximumRetryCount: http.count }).nullish().catch(null),
            Memory: http.count,
            NanoCpus: http.count,
            NetworkMode: http.text,
            Privileged: z.boolean().nullish().catch(null),
            CapAdd: z.array(z.string()).nullish().catch(null),
            Devices: z.array(z.object({ PathOnHost: http.text })).nullish().catch(null)
        })
        .nullish(),
    Mounts: http.rows(z.object({ Type: http.text, Name: http.text, Source: http.text, Destination: http.text })),
    NetworkSettings: z
        .object({ Networks: z.record(z.object({ Aliases: z.array(z.string()).nullish().catch(null) })).nullish() })
        .nullish()
        .catch(null)
});
export type Inspected = z.output<typeof inspected>;
export const imageDefaults = z.object({
    Config: z.object({ Env: z.array(z.string()).nullish(), Cmd: words, Entrypoint: words }).nullish()
});
export type ImageDefaults = z.output<typeof imageDefaults>;

const PROJECT_LABEL = "com.docker.compose.project";
const SWARM_LABEL = "com.docker.stack.namespace";

/** The names a Traefik label routes to a container. */
export function labelHosts(labels: Readonly<Record<string, string>> | null | undefined): string[] {
    return plan.hostnames(
        Object.entries(labels ?? {})
            .filter(([key]) => /^traefik\.http\.routers\..+\.rule$/.test(key))
            .flatMap(([, rule]) => [...rule.matchAll(/Host\(([^)]*)\)/g)].map((match) => (match[1] ?? "").replace(/[`"']/g, "")))
    );
}

/** A volume nobody named is called after where it is mounted. */
const volumeLabel = (name: string | null | undefined): string => (/^[0-9a-f]{64}$/.test(name ?? "") ? "" : (name ?? ""));

/** One container as a service: what was given to it, without what its image
 *  already says. */
export function partOfContainer(
    id: string,
    found: Inspected,
    image: ImageDefaults | null,
    host: string | null
): plan.Part {
    const { Config: config, HostConfig: settings } = found;
    const defaults = new Set(image?.Config?.Env ?? []);
    const same = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) =>
        JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
    const name = (found.Name ?? id).replace(/^\//, "");
    const bindings = Object.entries(settings?.PortBindings ?? {}).flatMap(([port, hosts]) =>
        hosts.map((entry) => ({ port, ...entry }))
    );
    const published = bindings.find((entry) => entry.HostPort && !/^(127\.|::1)/.test(entry.HostIp ?? ""));
    const health = config.Healthcheck?.Test;
    const entrypoint = same(config.Entrypoint, image?.Config?.Entrypoint) ? null : config.Entrypoint;
    return {
        id,
        name,
        compose: {
            image: config.Image,
            ports: bindings.map((entry) => `${entry.HostIp ? `${entry.HostIp}:` : ""}${entry.HostPort ?? ""}:${entry.port}`),
            expose: Object.keys(config.ExposedPorts ?? {}),
            volumes: found.Mounts.flatMap((mount) =>
                !mount.Destination || mount.Type === "tmpfs"
                    ? []
                    : [`${mount.Type === "volume" ? volumeLabel(mount.Name) : (mount.Source ?? "")}:${mount.Destination}`]
            ),
            ...(entrypoint ? { entrypoint } : {}),
            // A command left to the image, unless the entrypoint in front of it changed.
            ...(config.Cmd && (entrypoint || !same(config.Cmd, image?.Config?.Cmd)) ? { command: config.Cmd } : {}),
            restart:
                settings?.RestartPolicy?.Name === "on-failure"
                    ? `on-failure:${settings.RestartPolicy.MaximumRetryCount || 10}`
                    : settings?.RestartPolicy?.Name || "no",
            // Read so that what is not carried over is said.
            ...(settings?.Privileged ? { privileged: true } : {}),
            ...(settings?.CapAdd?.length ? { cap_add: settings.CapAdd } : {}),
            ...(settings?.Devices?.length ? { devices: settings.Devices.map((entry) => entry.PathOnHost ?? "") } : {}),
            ...(settings?.NetworkMode === "host" ? { network_mode: "host" } : {}),
            ...(settings?.Memory ? { mem_limit: String(settings.Memory) } : {}),
            ...(settings?.NanoCpus ? { cpus: String(settings.NanoCpus / 1e9) } : {}),
            ...(health && health.length > 1 ? { healthcheck: { test: health } } : {})
        },
        variables: Object.fromEntries(
            (config.Env ?? [])
                .filter((entry) => !defaults.has(entry) && entry.includes("="))
                .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)])
        ),
        domains: labelHosts(config.Labels),
        aliases: [
            ...new Set([
                name,
                ...Object.values(found.NetworkSettings?.Networks ?? {}).flatMap((entry) => entry.Aliases ?? [])
            ])
        ].filter((alias) => !id.startsWith(alias)),
        published: published && host ? { host, port: Number(published.HostPort) } : null
    };
}

/** Containers that are the platform rather than something it runs. */
const ownParts = (row: z.output<typeof container>): boolean =>
    /(^|\/)portainer\/(portainer|agent)/.test(row.Image ?? "") ||
    Object.keys(row.Labels ?? {}).some((key) => key.startsWith("io.portainer."));

export async function readPortainer(
    base: string,
    key: string,
    values: Readonly<Record<string, string>>,
    reach: Pick<http.ClientOptions, "allowPrivate">
): Promise<plan.PlatformPlan> {
    const client = http.platformClient(`${base}/api`, { ...reach, headers: { "X-API-Key": key } });
    const [endpoints, stacks] = await Promise.all([
        client.get("/endpoints", http.rows(endpoint)),
        client.get("/stacks", http.rows(stack))
    ]);
    const here = new URL(base).hostname;
    const running = endpoints.filter((row) => row.Status === 1);
    const several = running.length > 1;
    const machine = new Map(running.map((row) => [row.Id, row]));

    const fromStacks = await Promise.all(
        stacks
            .filter((row) => machine.has(row.EndpointId ?? -1))
            .map(async (row) => {
                const at = machine.get(row.EndpointId ?? -1);
                const name = several ? `${row.Name} (${at?.Name})` : row.Name;
                const file =
                    row.Type === KUBERNETES_STACK
                        ? null
                        : await client.maybe(
                              `/stacks/${row.Id}/file`,
                              z.object({ StackFileContent: z.string() })
                          );
                return {
                    id: `stack-${row.Id}`,
                    name,
                    environments: [
                        file
                            ? {
                                  name: "production",
                                  composes: [
                                      {
                                          id: `stack-${row.Id}`,
                                          name: row.Name,
                                          text: file.StackFileContent,
                                          values: Object.fromEntries(row.Env.map((entry) => [entry.name, entry.value])),
                                          domains: composeHosts(file.StackFileContent),
                                          aliases: (service: string) => [
                                              `${row.Name}-${service}-1`,
                                              `${row.Name}_${service}`
                                          ]
                                      }
                                  ]
                              }
                            : {
                                  name: "production",
                                  left: [{ name: row.Name, reason: "unsupported" as const, detail: "" }]
                              }
                    ]
                };
            })
    );
    const loose = await Promise.all(
        running.map(async (row) => {
            const root = `/endpoints/${row.Id}/docker`;
            const list = (await client.maybe(`${root}/containers/json?all=1`, http.rows(container))) ?? [];
            const alone = list.filter(
                (entry) => !entry.Labels?.[PROJECT_LABEL] && !entry.Labels?.[SWARM_LABEL] && !ownParts(entry)
            );
            const address = /^tcp:\/\/(\[[^\]]+\]|[^:]+)/.exec(row.URL ?? "")?.[1];
            const parts = await Promise.all(
                alone.map(async (entry) => {
                    const found = await client.maybe(`${root}/containers/${entry.Id}/json`, inspected);
                    if (!found) return [];
                    const image = await client.maybe(
                        `${root}/images/${encodeURIComponent(found.Config.Image ?? "")}/json`,
                        imageDefaults
                    );
                    return [partOfContainer(entry.Id, found, image, row.PublicURL || address || here)];
                })
            );
            return {
                id: `endpoint-${row.Id}`,
                name: row.Name,
                environments: [{ name: "production", parts: parts.flat() }]
            };
        })
    );
    return plan.readPlan([...fromStacks, ...loose], values);
}

/** The names each service of a Compose file is routed by, from its labels. */
export function composeHosts(text: string): Record<string, string[]> {
    return Object.fromEntries(
        plan.serviceLabels(text).map(([name, labels]) => [name, labelHosts(labels)])
    );
}
