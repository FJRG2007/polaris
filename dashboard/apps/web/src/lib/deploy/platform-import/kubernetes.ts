/**
 * A Kubernetes cluster, read with the access file its operator already has
 * (kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig).
 * Each namespace is a project: its deployments, stateful sets and daemon sets
 * are services, with their settings and secrets filled in, reached by the names
 * its Services give them and at the addresses its Ingresses route.
 *
 * The server's certificate is checked against the authority in the file. A file
 * that signs in by running a program is refused, because that would be running
 * whatever the file says.
 */

import { z } from "zod";
import { parse } from "yaml";
import * as plan from "./plan";
import * as http from "./http";
import type { ServerTls } from "@/lib/safe-fetch";

export const CLUSTER_FILE_MOST = 512 * 1024;

const named = <T extends z.ZodTypeAny>(key: string, value: T) =>
    http.rows(z.object({ name: z.string(), [key]: value } as { name: z.ZodString } & Record<string, T>));
const clusterFile = z.object({
    "current-context": http.text,
    clusters: named(
        "cluster",
        z.object({
            server: z.string(),
            "certificate-authority-data": http.text,
            "certificate-authority": http.text,
            "insecure-skip-tls-verify": http.flag,
            "tls-server-name": http.text
        })
    ),
    contexts: named("context", z.object({ cluster: z.string(), user: http.text })),
    users: named(
        "user",
        z.object({
            token: http.text,
            username: http.text,
            password: http.text,
            "client-certificate-data": http.text,
            "client-key-data": http.text,
            "client-certificate": http.text,
            exec: z.unknown(),
            "auth-provider": z.unknown()
        })
    )
});

export interface ClusterAccess {
    readonly server: string;
    readonly name: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly tls: ServerTls;
}

/** Where a cluster is and how to sign in to it, out of its access file. */
export function clusterAccess(text: string): ClusterAccess {
    const refuse = (code: http.RefusalCode): never => {
        throw new http.PlatformRefusal(code);
    };
    if (text.length > CLUSTER_FILE_MOST) refuse("clusterFile");
    let raw: unknown;
    try {
        raw = parse(text);
    } catch {
        refuse("clusterFile");
    }
    const read = clusterFile.safeParse(raw);
    if (!read.success) return refuse("clusterFile");
    const file = read.data;
    const context = (
        file.contexts.find((entry) => entry.name === file["current-context"]) ?? file.contexts[0]
    )?.context as { cluster: string; user: string | null } | undefined;
    const cluster = file.clusters.find((entry) => entry.name === context?.cluster)?.cluster as
        | Record<string, string | null>
        | undefined;
    const user = file.users.find((entry) => entry.name === context?.user)?.user as
        | Record<string, string | null>
        | undefined;
    if (!context || !cluster?.server || !user) return refuse("clusterFile");
    if (user.exec || user["auth-provider"]) return refuse("clusterProgram");
    // Files on the machine it was copied from, which is not this one.
    if (user["client-certificate"] || cluster["certificate-authority"]) return refuse("clusterFile");
    const decode = (value: string | null | undefined) =>
        value ? Buffer.from(value, "base64").toString("utf8") : undefined;
    const server = cluster.server.replace(/\/+$/, "");
    if (!/^https:\/\//i.test(server)) return refuse("clusterFile");
    const ca = decode(cluster["certificate-authority-data"]);
    const cert = decode(user["client-certificate-data"]);
    const key = decode(user["client-key-data"]);
    const authorization = user.token
        ? `Bearer ${user.token}`
        : user.username
          ? `Basic ${Buffer.from(`${user.username}:${user.password ?? ""}`).toString("base64")}`
          : null;
    if (!authorization && !(cert && key)) return refuse("clusterFile");
    return {
        server,
        name: context.cluster,
        headers: authorization ? { Authorization: authorization } : {},
        tls: {
            ...(ca ? { ca } : {}),
            ...(cert && key ? { cert, key } : {}),
            ...(cluster["tls-server-name"] ? { servername: cluster["tls-server-name"] } : {})
        }
    };
}

/* -------------------------------------------------------------------------- */
/* What the cluster answers                                                    */
/* -------------------------------------------------------------------------- */

const labels = z.record(z.string()).nullish().catch(null);
const metadata = z.object({ name: z.string(), namespace: z.string().default("default"), labels });
const reference = z.object({ name: http.text, key: z.string(), optional: http.flag }).nullish().catch(null);
const container = z.object({
    name: z.string(),
    image: http.text,
    command: z.array(z.string()).nullish(),
    args: z.array(z.string()).nullish(),
    env: http.rows(
        z.object({
            name: z.string(),
            value: http.text,
            valueFrom: z
                .object({ configMapKeyRef: reference, secretKeyRef: reference, fieldRef: z.unknown() })
                .nullish()
                .catch(null)
        })
    ),
    envFrom: http.rows(
        z.object({
            prefix: http.text,
            configMapRef: z.object({ name: http.text }).nullish(),
            secretRef: z.object({ name: http.text }).nullish()
        })
    ),
    ports: http.rows(z.object({ name: http.text, containerPort: z.number(), protocol: http.text })),
    volumeMounts: http.rows(z.object({ name: z.string(), mountPath: z.string(), subPath: http.text })),
    resources: z.object({ limits: z.object({ cpu: http.text, memory: http.text }).nullish() }).nullish().catch(null)
});
type Container = z.output<typeof container>;
const items = http.rows(z.object({ key: z.string(), path: z.string() }));
const workload = z.object({
    metadata,
    spec: z.object({
        replicas: http.count,
        template: z.object({
            metadata: z.object({ labels }).nullish(),
            spec: z.object({
                containers: http.rows(container),
                volumes: http.rows(
                    z.object({
                        name: z.string(),
                        configMap: z.object({ name: http.text, items }).nullish().catch(null),
                        secret: z.object({ secretName: http.text, items }).nullish().catch(null),
                        persistentVolumeClaim: z.object({ claimName: z.string() }).nullish().catch(null),
                        hostPath: z.object({ path: z.string() }).nullish().catch(null)
                    })
                )
            })
        }),
        volumeClaimTemplates: http.rows(z.object({ metadata: z.object({ name: z.string() }) }))
    })
});
type Workload = z.output<typeof workload>;
const service = z.object({
    metadata,
    spec: z.object({
        selector: labels,
        type: http.text,
        ports: http.rows(z.object({ name: http.text, port: z.number(), targetPort: http.text, nodePort: http.count }))
    }),
    status: z
        .object({
            loadBalancer: z.object({ ingress: http.rows(z.object({ ip: http.text, hostname: http.text })) }).nullish()
        })
        .nullish()
        .catch(null)
});
type Service = z.output<typeof service>;
const ingress = z.object({
    metadata,
    spec: z.object({
        rules: http.rows(
            z.object({
                host: http.text,
                http: z
                    .object({
                        paths: http.rows(
                            z.object({
                                path: http.text,
                                backend: z.object({ service: z.object({ name: z.string() }).nullish() })
                            })
                        )
                    })
                    .nullish()
            })
        )
    })
});
const values = z.object({ metadata, type: http.text, data: z.record(z.string()).nullish().catch(null) });
const job = z.object({ metadata });

const PAGE = 250;
const PAGES = 40;
const SYSTEM = /^(kube-.*|cattle-.*|calico-.*|tigera-.*|cert-manager|ingress-nginx|traefik|metallb-system|longhorn-system|local-path-storage|istio-system|linkerd.*|monitoring|flux-system|argocd)$/;

async function all<S extends z.ZodTypeAny>(
    client: http.PlatformClient,
    path: string,
    row: S
): Promise<z.output<S>[] | null> {
    const page = z.object({
        metadata: z.object({ continue: http.text }).nullish(),
        items: http.rows(row)
    });
    const out: z.output<S>[] = [];
    let after = "";
    for (let at = 0; at < PAGES; at += 1) {
        const read = await client.maybe(`${path}?limit=${PAGE}${after}`, page);
        if (!read) return at === 0 ? null : out;
        out.push(...(read.items as z.output<S>[]));
        const next = read.metadata?.continue;
        if (!next) return out;
        after = `&continue=${encodeURIComponent(next)}`;
    }
    throw new http.PlatformRefusal("tooMuch");
}

/** "500m" of a processor, as a number of them. */
export function processors(value: string | null | undefined): string | null {
    const match = /^(\d+(?:\.\d+)?)(m?)$/.exec(value ?? "");
    if (!match) return null;
    const count = Number(match[1]) / (match[2] ? 1000 : 1);
    return count > 0 ? String(count) : null;
}

/** "512Mi" and "1G", in bytes. */
export function memoryBytes(value: string | null | undefined): string | null {
    const match = /^(\d+(?:\.\d+)?)([KMGT]i?|k)?$/.exec(value ?? "");
    if (!match) return null;
    const unit = match[2] ?? "";
    const power = " KMGT".indexOf(unit.charAt(0).toUpperCase() || " ");
    const bytes = Number(match[1]) * (unit.endsWith("i") ? 1024 : 1000) ** power;
    return bytes > 0 ? String(Math.round(bytes)) : null;
}

/** `$(NAME)` in a value, filled from the variables before it. */
const expand = (value: string, known: Readonly<Record<string, string>>): string =>
    value.replace(/\$\(([\w.-]+)\)/g, (whole, name: string) =>
        Object.hasOwn(known, name) ? (known[name] as string) : whole
    );

export async function readKubernetes(
    text: string,
    typed: Readonly<Record<string, string>>,
    reach: Pick<http.ClientOptions, "allowPrivate">
): Promise<plan.PlatformPlan> {
    const access = clusterAccess(text);
    const client = http.platformClient(access.server, { ...reach, headers: access.headers, tls: access.tls });
    const [deployments, sets, daemons, services, ingresses, maps, secrets, crons] = await Promise.all([
        all(client, "/apis/apps/v1/deployments", workload),
        all(client, "/apis/apps/v1/statefulsets", workload),
        all(client, "/apis/apps/v1/daemonsets", workload),
        all(client, "/api/v1/services", service),
        all(client, "/apis/networking.k8s.io/v1/ingresses", ingress),
        all(client, "/api/v1/configmaps", values),
        all(client, "/api/v1/secrets", values),
        all(client, "/apis/batch/v1/cronjobs", job)
    ]);
    if (!deployments && !sets) throw new http.PlatformRefusal("forbidden");

    const at = (namespace: string, name: string) => `${namespace}/${name}`;
    const plain = new Map((maps ?? []).map((row) => [at(row.metadata.namespace, row.metadata.name), row.data ?? {}]));
    const secret = new Map(
        (secrets ?? []).map((row) => [
            at(row.metadata.namespace, row.metadata.name),
            Object.fromEntries(
                Object.entries(row.data ?? {}).map(([key, value]) => [key, Buffer.from(value, "base64").toString("utf8")])
            )
        ])
    );
    let hidden = false;

    const variablesOf = (namespace: string, from: Container): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const source of from.envFrom) {
            const name = source.configMapRef?.name ?? source.secretRef?.name;
            const found = name ? (source.configMapRef ? plain : secret).get(at(namespace, name)) : undefined;
            if (!found) hidden = true;
            for (const [key, value] of Object.entries(found ?? {})) out[`${source.prefix ?? ""}${key}`] = value;
        }
        for (const entry of from.env) {
            const asked = entry.valueFrom?.configMapKeyRef ?? entry.valueFrom?.secretKeyRef;
            if (entry.value !== null) out[entry.name] = expand(entry.value, out);
            else if (asked) {
                const found = (entry.valueFrom?.configMapKeyRef ? plain : secret).get(at(namespace, asked.name ?? ""));
                const value = found?.[asked.key];
                if (value !== undefined) out[entry.name] = value;
                else if (!asked.optional) hidden = true;
            }
            // What is left is about the pod itself, which there is none of here.
        }
        return out;
    };

    const selects = (row: Service, load: Workload): boolean => {
        const wanted = Object.entries(row.spec.selector ?? {});
        const have = load.spec.template.metadata?.labels ?? {};
        return (
            row.metadata.namespace === load.metadata.namespace &&
            wanted.length > 0 &&
            wanted.every(([key, value]) => have[key] === value)
        );
    };

    const partsOf = (load: Workload): plan.Part[] => {
        const { namespace, name } = load.metadata;
        const reachedBy = (services ?? []).filter((row) => selects(row, load));
        const hosts = plan.hostnames(
            (ingresses ?? [])
                .filter((row) => row.metadata.namespace === namespace)
                .flatMap((row) => row.spec.rules)
                .filter((rule) =>
                    rule.http?.paths.some((path) =>
                        reachedBy.some((row) => row.metadata.name === path.backend.service?.name)
                    )
                )
                .map((rule) => rule.host)
        );
        const claims = new Set(load.spec.volumeClaimTemplates.map((entry) => entry.metadata.name));
        return load.spec.template.spec.containers.map((one, index): plan.Part => {
            const variables = variablesOf(namespace, one);
            const files: { path: string; content: string }[] = [];
            const volumes: string[] = [];
            for (const mount of one.volumeMounts) {
                const volume = load.spec.template.spec.volumes.find((entry) => entry.name === mount.name);
                if (claims.has(mount.name)) volumes.push(`${mount.name}:${mount.mountPath}`);
                else if (volume?.persistentVolumeClaim)
                    volumes.push(`${volume.persistentVolumeClaim.claimName}:${mount.mountPath}`);
                else if (volume?.hostPath) volumes.push(`${volume.hostPath.path}:${mount.mountPath}`);
                else {
                    const kept = volume?.configMap ?? volume?.secret;
                    if (!kept) continue;
                    const from = volume?.configMap
                        ? plain.get(at(namespace, String(volume.configMap.name)))
                        : secret.get(at(namespace, String(volume?.secret?.secretName)));
                    if (!from) hidden = true;
                    const paths =
                        kept.items.length > 0
                            ? kept.items.map((entry) => [entry.path, from?.[entry.key]] as const)
                            : Object.entries(from ?? {});
                    for (const [path, content] of paths)
                        if (content !== undefined && (!mount.subPath || mount.subPath === path))
                            files.push({
                                path: mount.subPath ? mount.mountPath : `${mount.mountPath.replace(/\/+$/, "")}/${path}`,
                                content
                            });
                }
            }
            // The first container is the one a Service reaches, unless another
            // declares the port it asks for.
            const ports = one.ports.filter((port) => port.protocol !== "UDP");
            const answers = (target: string | null, port: number): number | null => {
                const wanted = target ?? String(port);
                const found = ports.find((entry) => entry.name === wanted || String(entry.containerPort) === wanted);
                return found?.containerPort ?? (index === 0 && /^\d+$/.test(wanted) ? Number(wanted) : null);
            };
            const portMap: Record<number, number> = {};
            const aliases: string[] = [];
            let published: plan.Part["published"] = null;
            for (const row of reachedBy)
                for (const port of row.spec.ports) {
                    const here = answers(port.targetPort, port.port);
                    if (here === null) continue;
                    if (port.port !== here) portMap[port.port] = here;
                    const names = [
                        row.metadata.name,
                        `${row.metadata.name}.${namespace}`,
                        `${row.metadata.name}.${namespace}.svc`,
                        `${row.metadata.name}.${namespace}.svc.cluster.local`
                    ];
                    for (const alias of names) if (!aliases.includes(alias)) aliases.push(alias);
                    const outside = row.status?.loadBalancer?.ingress[0];
                    const host = outside?.ip ?? outside?.hostname;
                    if (host) published ??= { host, port: port.port };
                }
            const memory = memoryBytes(one.resources?.limits?.memory);
            const cpus = processors(one.resources?.limits?.cpu);
            return {
                id: `${namespace}/${name}/${one.name}`,
                name: load.spec.template.spec.containers.length > 1 && index > 0 ? `${name}-${one.name}` : name,
                compose: {
                    image: one.image,
                    expose: [...new Set([...Object.values(portMap), ...ports.map((port) => port.containerPort)])],
                    volumes,
                    ...(one.command ? { entrypoint: one.command.map((word) => expand(word, variables)) } : {}),
                    ...(one.args ? { command: one.args.map((word) => expand(word, variables)) } : {}),
                    ...(memory ? { mem_limit: memory } : {}),
                    ...(cpus ? { cpus } : {}),
                    ...((load.spec.replicas ?? 1) > 1 ? { deploy: { replicas: load.spec.replicas } } : {})
                },
                variables,
                files,
                domains: index === 0 ? hosts : [],
                aliases: [],
                // A short name means a different thing in every namespace.
                group: namespace,
                groupAliases: aliases,
                portMap,
                published
            };
        });
    };

    const spaces = new Map<string, { parts: plan.Part[]; left: plan.Left[] }>();
    const space = (name: string) => {
        const found = spaces.get(name) ?? { parts: [], left: [] };
        spaces.set(name, found);
        return found;
    };
    for (const load of [...(deployments ?? []), ...(sets ?? []), ...(daemons ?? [])])
        if (!SYSTEM.test(load.metadata.namespace)) space(load.metadata.namespace).parts.push(...partsOf(load));
    for (const row of crons ?? [])
        if (!SYSTEM.test(row.metadata.namespace))
            space(row.metadata.namespace).left.push({ name: row.metadata.name, reason: "job", detail: "" });

    return plan.readPlan(
        [...spaces].map(([name, found]) => ({
            id: name,
            name: name === "default" ? access.name : name,
            environments: [{ name: "production", ...found }]
        })),
        typed,
        hidden || secrets === null || maps === null
    );
}
