import { Polar } from "@onpolaris/polar";
import type * as types from "./types.js";
import { ROUTES, type RouteName } from "./routes.js";
import { readSse, type SseState } from "@onpolaris/polar/sse";
import { Transport, type TransportOptions, type TransportRequest } from "@onpolaris/polar/transport";

export type PolarisOptions = TransportOptions;

type Query = object | undefined;

interface Send extends Pick<TransportRequest, "body" | "headers" | "signal" | "timeoutMs"> {
    params?: Record<string, string>;
    query?: Query;
}

export interface EventsOptions {
    /** Start after this cursor (a frame's `cursor`, or a session's). */
    after?: string;
    signal?: AbortSignal;
    /** Reconnects in a row that may fail before the stream gives up. */
    maxRetries?: number;
}

/** A body sent as it is: a file, an archive. */
export type Upload = Blob | Uint8Array | ReadableStream<Uint8Array>;

/** An upload may take far longer than a question. */
const UPLOAD_MS = 10 * 60_000;
const RECONNECT_MS = 5_000;

const env = (name: string): string | undefined =>
    (globalThis as { process?: { env?: Record<string, string | undefined>; }; }).process?.env?.[name] || undefined;

/** The address of the instance, from whichever form of it was given. */
export function instanceAddress(input: string): string {
    return input.trim().replace(/\/+$/, "").replace(/(\/api)?(\/polar)?(\/v1)?$/, "");
}

/** `{id}` filled in; a service may be named `project/service`, which stays one segment. */
function pathOf(template: string, params: Record<string, string>, query: Query): string {
    const path = template.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {})) {
        if (value !== undefined) search.set(name, String(value));
    }
    const text = search.toString();
    return text ? `${path}?${text}` : path;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal?.addEventListener("abort", done, { once: true });
    });
}

function api(options: PolarisOptions) {
    const address = options.baseUrl ?? env("POLARIS_URL");
    if (!address) throw new TypeError("Set baseUrl or POLARIS_URL to the address of your Polaris.");
    const apiKey = options.apiKey ?? env("POLARIS_API_KEY");
    const transport = new Transport({
        ...options,
        ...(apiKey ? { apiKey } : {}),
        baseUrl: `${instanceAddress(address)}/api/v1`
    });

    const request = (name: RouteName, send: Send): [string, TransportRequest] => {
        const [method, template] = ROUTES[name];
        const { params = {}, query, ...rest } = send;
        return [pathOf(template, params, query), { ...rest, method }];
    };
    return {
        transport,
        async json<T>(name: RouteName, send: Send = {}): Promise<T> {
            return (await transport.json<T>(...request(name, send))).data;
        },
        /** The answer itself, for a file to stream. The caller reads it. */
        async raw(name: RouteName, send: Send = {}): Promise<Response> {
            const opened = await transport.open(...request(name, send));
            opened.release();
            return opened.response;
        }
    };
}

type Api = ReturnType<typeof api>;

function deployApp({ json, raw }: Api) {
    const service = (id: string) => ({ params: { id } });
    const variables = (list: RouteName, set: RouteName, load: RouteName) => ({
        list: (id: string) => json<{ variables: types.Variable[]; }>(list, service(id)),
        set: (id: string, key: string, value: string, options: types.VariableWrite = {}) =>
            json<{ saved: string; redeployed: boolean; }>(set, { ...service(id), body: { key, value, ...options } }),
        /** Every `KEY=value` line of a `.env` text. */
        import: (id: string, text: string, options: types.VariableWrite = {}) =>
            json<{ count: number; redeployed: boolean; }>(load, { ...service(id), body: { text, ...options } })
    });
    return {
        projects: () => json<types.Entity>("projects"),
        services: {
            list: () => json<types.Entity>("services"),
            get: (id: string) => json<types.Entity>("service", service(id)),
            deploy: (id: string) => json<types.Entity>("deploy", service(id)),
            restart: (id: string) => json<types.Entity>("restart", service(id)),
            start: (id: string) => json<types.Entity>("start", service(id)),
            stop: (id: string) => json<types.Entity>("stop", service(id)),
            logs: (id: string, query: { tail?: number; since?: string; } = {}) =>
                json<{ log: string; }>("logs", { ...service(id), query }),
            deployments: (id: string) => json<types.Entity>("deployments", service(id)),
            imageTag: (id: string) => json<{ repository: string; }>("imageTag", service(id)),
            /** Deploy a gzipped image archive. */
            deployImage: (id: string, archive: Upload, options: { commit?: string; message?: string; } = {}) =>
                json<{ deploymentId: string; }>("deployImage", {
                    ...service(id),
                    body: archive,
                    headers: {
                        "content-type": "application/gzip",
                        ...(options.commit ? { "x-polaris-commit": options.commit } : {}),
                        ...(options.message ? { "x-polaris-message": encodeURIComponent(options.message) } : {})
                    },
                    timeoutMs: UPLOAD_MS
                }),
            /** Deploy a zip of a folder. */
            deploySource: (id: string, zip: Upload, options: { name?: string; idempotencyKey?: string; } = {}) =>
                json<{ deploymentId: string; files: number; bytes: number; }>("deploySource", {
                    ...service(id),
                    body: zip,
                    headers: {
                        "content-type": "application/zip",
                        ...(options.name ? { "x-polaris-name": encodeURIComponent(options.name) } : {}),
                        ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {})
                    },
                    timeoutMs: UPLOAD_MS
                }),
            variables: variables("serviceVariables", "setServiceVariable", "importServiceVariables"),
            env: {
                list: (id: string) => json<types.Entity>("env", service(id)),
                set: (id: string, name: string, value: string, options: types.VariableWrite = {}) =>
                    json<types.Entity>("putEnv", { params: { id, name }, body: { value, ...options } }),
                remove: (id: string, name: string, options: { redeploy?: boolean; } = {}) =>
                    json<types.Entity>("removeEnv", { params: { id, name }, query: options })
            }
        },
        environments: {
            variables: variables("environmentVariables", "setEnvironmentVariable", "importEnvironmentVariables")
        },
        variables: {
            value: (id: string) => json<types.Entity>("variableValue", service(id)),
            remove: (id: string) => json<types.Entity>("removeVariable", service(id))
        },
        deployments: {
            get: (id: string) => json<types.Entity>("deployment", service(id)),
            cancel: (id: string) => json<types.Entity>("cancelDeployment", service(id)),
            rollback: (id: string) => json<types.Entity>("rollback", service(id))
        },
        domains: {
            list: (serviceId: string) => json<types.Entity>("domains", service(serviceId)),
            add: (serviceId: string, domain: types.NewDomain = {}) =>
                json<types.Entity>("addDomain", { ...service(serviceId), body: domain }),
            remove: (id: string) => json<types.Entity>("removeDomain", service(id))
        },
        tunnels: {
            list: () => json<{ shares: types.Entity[]; }>("shares"),
            create: (share: types.Entity) => json<types.Entity>("createShare", { body: share }),
            stop: (id: string) => json<{ stopped: true; }>("stopShare", service(id)),
            heartbeat: (id: string) => json<{ alive: boolean; endpoint: string | null; }>("shareHeartbeat", service(id))
        },
        /** Values and files an environment's apps keep, on the environment's own key. */
        store: {
            /** One operation, or up to 100 run in order. */
            values: <T = unknown>(operations: types.StoreOperation | types.StoreOperation[]) =>
                json<T>("storeValues", { body: operations }),
            files: {
                list: (query: { prefix?: string; after?: string; limit?: number; } = {}) =>
                    json<types.Entity>("storeFiles", { query }),
                apply: (action: types.StoreFileAction) => json<types.Entity>("storeFileAction", { body: action }),
                read: (path: string) => raw("readStoreFile", { query: { path } }),
                write: (path: string, content: Upload, options: { public?: boolean; contentType?: string; } = {}) =>
                    json<types.Entity>("writeStoreFile", {
                        query: { path, public: options.public },
                        body: content,
                        headers: options.contentType ? { "content-type": options.contentType } : {},
                        timeoutMs: UPLOAD_MS
                    }),
                remove: (path: string) => json<types.Entity>("removeStoreFile", { query: { path } })
            }
        }
    };
}

function codeApp({ transport, json, raw }: Api) {
    const one = (id: string) => ({ params: { id } });

    /**
     * Follow a session from `after` (or its start) until it ends. A dropped
     * connection resumes with `Last-Event-ID`; nothing is sent twice.
     */
    async function* events(id: string, options: EventsOptions = {}): AsyncGenerator<types.SessionFrame> {
        const state: SseState = { retry: null, lastId: options.after ?? null };
        const maxRetries = options.maxRetries ?? 5;
        let failures = 0;
        while (!options.signal?.aborted) {
            const path = pathOf(ROUTES.events[1], { id }, undefined);
            let opened;
            try {
                opened = await transport.open(path, {
                    method: "GET",
                    headers: {
                        accept: "text/event-stream",
                        ...(state.lastId ? { "last-event-id": state.lastId } : {})
                    },
                    signal: options.signal
                });
            } catch (caught) {
                if (options.signal?.aborted) return;
                // A refusal is an answer, not a dropped line: asking again gets the same one.
                if ((caught as { status?: number; }).status !== undefined || ++failures > maxRetries) throw caught;
                await wait(state.retry ?? RECONNECT_MS, options.signal);
                continue;
            }
            try {
                if (!opened.response.body) return;
                for await (const message of readSse(opened.response.body, state, opened.touch)) {
                    failures = 0;
                    if (!["session", "event", "message", "end"].includes(message.event)) continue;
                    let data: unknown;
                    try {
                        data = JSON.parse(message.data);
                    } catch {
                        continue;
                    }
                    const frame = { type: message.event, cursor: message.id ?? "", data } as types.SessionFrame;
                    yield frame;
                    if (frame.type === "end") return;
                }
            } catch (caught) {
                if (options.signal?.aborted) return;
                if (++failures > maxRetries) throw opened.failure(caught);
            } finally {
                opened.release();
            }
            // A long stream is closed by the server on purpose and resumed at once.
            await wait(failures > 0 ? (state.retry ?? RECONNECT_MS) : 0, options.signal);
        }
    }

    const run = (id: string, body: types.ExecRequest) =>
        json<types.ExecResult>("exec", { ...one(id), body, timeoutMs: (body.waitSeconds ?? 30) * 1000 + 30_000 });
    const read = (id: string, exec: string, query: { stdout?: number; stderr?: number; waitSeconds?: number; } = {}) =>
        json<types.ExecResult>("execRead", {
            params: { id, exec },
            query,
            timeoutMs: (query.waitSeconds ?? 0) * 1000 + 30_000
        });

    return {
        sessions: {
            list: (query: { live?: boolean; after?: string; } = {}) =>
                json<{ sessions: types.Session[]; next: string | null; }>("sessions", { query }),
            get: (id: string) => json<{ session: types.Session; cursor: string; }>("session", one(id)),
            create: (body: types.NewSession) =>
                json<{ session: types.Session; queuedAt: number | null; }>("createSession", { body }),
            prompt: (id: string, text: string) => json<{ sent: true; }>("prompt", { ...one(id), body: { text } }),
            /** Stop the turn it is on; the session stays up. */
            abort: (id: string) => json<{ aborted: true; }>("abort", { ...one(id), body: {} }),
            stop: (id: string) => json<{ stopped: true; }>("stopSession", { ...one(id), body: {} }),
            tag: (id: string, tags: { add?: string[]; remove?: string[]; }) =>
                json<types.Entity>("tag", { ...one(id), body: tags }),
            archive: (id: string, archived = true) => json<types.Entity>("archive", { ...one(id), body: { archived } }),
            message: (id: string, text: string, from?: string) =>
                json<types.Entity>("message", { ...one(id), body: { text, ...(from ? { from } : {}) } }),
            /** What the session is waiting on, or null. */
            permission: (id: string) => json<{ request: types.PermissionRequest | null; }>("permission", one(id)),
            answer: (id: string, answer: types.PermissionAnswer) =>
                json<{ status: types.PermissionAnswer["choice"]; }>("answerPermission", { ...one(id), body: answer }),
            /** The web servers on its machine; a preview reaches the `open` ones. */
            ports: (id: string) => json<{ open: number[]; inside: number[]; }>("ports", one(id)),
            /** Start one to five sessions on copies of its machine, each with this task. */
            copy: (id: string, prompt: string, count = 1) =>
                json<{ copying: number; }>("copySession", { ...one(id), body: { prompt, count } }),
            events,
            exec: {
                run,
                read,
                /** Run a command to its end, however long it takes, with all it said. */
                async finish(id: string, body: types.ExecRequest): Promise<types.ExecResult> {
                    let last = await run(id, body);
                    let { stdout, stderr } = last;
                    while (last.running || last.more) {
                        last = await read(id, last.id, {
                            stdout: last.stdoutOffset,
                            stderr: last.stderrOffset,
                            waitSeconds: last.more ? 0 : 30
                        });
                        stdout += last.stdout;
                        stderr += last.stderr;
                    }
                    return { ...last, stdout, stderr };
                },
                /** End a command and everything it started. */
                end: (id: string, exec: string) => json<{ ended: true; }>("execEnd", { params: { id, exec } })
            },
            files: {
                list: (id: string, path = "") =>
                    json<{ path: string; entries: types.FileEntry[]; truncated: boolean; }>("files", {
                        ...one(id),
                        query: { path }
                    }),
                read: (id: string, path: string) => raw("readFile", { ...one(id), query: { path } }),
                /** Write a file, making the folders on the way. */
                write: (id: string, path: string, content: string | Upload) =>
                    json<{ path: string; size: number; }>("writeFile", {
                        ...one(id),
                        query: { path },
                        body: typeof content === "string" ? new TextEncoder().encode(content) : content,
                        timeoutMs: UPLOAD_MS
                    }),
                remove: (id: string, path: string) =>
                    json<{ removed: true; }>("removeFile", { ...one(id), query: { path } })
            }
        },
        environments: {
            list: () => json<types.Entity>("environments"),
            get: (id: string) => json<types.Entity>("environment", one(id)),
            create: (input: types.EnvironmentInput) => json<types.Entity>("createEnvironment", { body: input }),
            update: (id: string, input: types.EnvironmentInput) =>
                json<types.Entity>("updateEnvironment", { ...one(id), body: input }),
            remove: (id: string) => json<types.Entity>("removeEnvironment", one(id))
        }
    };
}

function appsApp({ json }: Api) {
    return {
        list: () => json<{ apps: types.Entity[]; }>("apps"),
        create: (app: types.AppChange & { name: string; }) => json<{ app: types.Entity; }>("createApp", { body: app }),
        update: (id: string, change: types.AppChange) =>
            json<{ app: types.Entity; }>("updateApp", { params: { id }, body: change }),
        /** The accounts and providers an app may be given, with their ids. */
        connections: () => json<{ connections: types.Entity[]; }>("appConnections")
    };
}

function emailApp({ json }: Api) {
    return {
        send: (email: types.Email) =>
            json<{ id: string; status: string; skipped: string[]; }>("sendEmail", { body: email }),
        get: (id: string) => json<types.Entity>("email", { params: { id } }),
        received: {
            list: (query: { after?: string; limit?: number; } = {}) =>
                json<{ emails: types.ReceivedEmail[]; next: string | null; }>("receivedEmails", { query }),
            get: (id: string) => json<types.ReceivedEmail>("receivedEmail", { params: { id } })
        },
        check: (email: string) => json<types.Entity>("checkEmail", { body: { email } })
    };
}

export class Polaris {
    /** Who the key is. */
    readonly account;
    readonly analytics;
    readonly vpn;
    readonly deploy;
    /** Agent sessions and their environments. */
    readonly code;
    readonly email;
    /** The apps of the AI gateway: what each may use, in what order, and its limits. */
    readonly apps;
    #polar: Polar | undefined;
    readonly #options: PolarisOptions;

    constructor(options: PolarisOptions = {}) {
        const calls = api(options);
        const { json, raw } = calls;
        this.#options = options;
        this.account = {
            me: () => json<types.Me>("me"),
            /** The photo, or status 204 when there is none. */
            avatar: () => raw("avatar")
        };
        this.analytics = {
            stats: (query: {
                scopeType: "application" | "polaris" | "external";
                range: string;
                scopeId?: string;
                filters?: string;
                compare?: string;
                breakdown?: string;
            }) => json<types.Entity>("statsRead", { query }),
            identify: (visitor: types.Entity) =>
                json<{ ok: true; visitorId: string; }>("identify", { body: visitor }),
            track: (event: types.Entity) => json<{ ok: true; }>("track", { body: event })
        };
        this.vpn = {
            nodes: () => json<{ nodes: types.VpnNode[]; }>("vpnNodes"),
            /** Send only the public half of the device's WireGuard key. */
            connect: (device: { nodeId: string; name: string; publicKey: string; }) =>
                json<types.VpnDevice>("vpnConnect", { body: device })
        };
        this.deploy = deployApp(calls);
        this.code = codeApp(calls);
        this.email = emailApp(calls);
        this.apps = appsApp(calls);
    }

    /** The AI gateway, as `@onpolaris/polar`. */
    get polar(): Polar {
        const baseUrl = this.#options.baseUrl ?? env("POLARIS_URL");
        return (this.#polar ??= new Polar({ ...this.#options, ...(baseUrl ? { baseUrl: instanceAddress(baseUrl) } : {}) }));
    }
}

/**
 * Exchange the identity a CI job was signed with for a key that deploys its
 * project for half an hour. Takes no API key.
 */
export async function exchangeCiToken(
    identity: string,
    options: Omit<PolarisOptions, "apiKey"> = {}
): Promise<{ token: string; expiresAt: string; projectId: string; }> {
    const baseUrl = options.baseUrl ?? env("POLARIS_URL");
    if (!baseUrl) throw new TypeError("Set baseUrl or POLARIS_URL to the address of your Polaris.");
    const transport = new Transport({ ...options, anonymous: true, baseUrl: `${instanceAddress(baseUrl)}/api/v1` });
    const answer = await transport.json<{ token: string; expiresAt: string; projectId: string; }>(ROUTES.ciToken[1], {
        method: "POST",
        body: { token: identity }
    });
    return answer.data;
}
