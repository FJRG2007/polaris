/**
 * Reading a Compose file as services of Polaris's own.
 *
 * Each service in the file becomes a service here rather than one block that runs
 * whole: it gets its own logs, domains, variables, rollbacks and changes over
 * without a cut like any other, and it answers the others by the name the file
 * gave it. What a service here has no setting for is said beside it, never dropped
 * in silence.
 *
 * Pure: the file's text goes in, with whatever other files it names, and nothing
 * is fetched or stored from here.
 */

import { parse } from "yaml";
import { parseDotEnv } from "./dotenv";
import { privateNameProblem } from "@polaris/core";
import { fileContentProblem, filePathProblem } from "./service-files-schema";

/** The names a repository keeps one under, the one the tools prefer first. */
export const STACK_FILE_NAMES = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml"
] as const;

export const MAX_STACK_BYTES = 256 * 1024;
export const MAX_STACK_SERVICES = 50;

/** Something the reader should know about a service before creating it. */
export type StackNote =
    | { readonly code: "ignored"; readonly fields: string }
    | { readonly code: "hostPath"; readonly path: string }
    | { readonly code: "folder"; readonly path: string; readonly target: string }
    | { readonly code: "sharedVolume"; readonly volume: string }
    | { readonly code: "fileMissing"; readonly path: string }
    | { readonly code: "ports"; readonly ports: string }
    | { readonly code: "renamed"; readonly name: string }
    | { readonly code: "runsOnce" };

/** Why a service in the file cannot be created here. */
export type StackProblem = "noSource" | "context" | "name" | "command" | "needsRepository";

export interface StackVariable {
    readonly key: string;
    readonly value: string;
    readonly isSecret: boolean;
}

export interface StackService {
    /** Its name in the file. */
    readonly key: string;
    /** The name it is created under and answers to. */
    readonly name: string;
    readonly problem: StackProblem | null;
    readonly image: string | null;
    readonly build: {
        readonly directory: string;
        readonly dockerfile: string;
        readonly target: string;
        readonly args: Readonly<Record<string, string>>;
    } | null;
    readonly entrypoint: readonly string[] | null;
    readonly command: readonly string[] | null;
    /** The port it listens on inside; null leaves it to the image. */
    readonly port: number | null;
    /** Whether the file publishes a port a browser would open. */
    readonly web: boolean;
    readonly variables: readonly StackVariable[];
    readonly volumes: readonly { readonly name: string; readonly mountPath: string }[];
    readonly files: readonly { readonly path: string; readonly content: string }[];
    readonly healthcheck: {
        readonly test: readonly string[];
        readonly intervalSeconds?: number;
        readonly retries?: number;
        readonly startPeriodSeconds?: number;
    } | null;
    readonly restart: { readonly policy: "never" | "on-failure" | "always"; readonly retries: number };
    readonly replicas: number;
    readonly cpuLimit: number | null;
    readonly memoryLimitMb: number | null;
    /** Names, in the file, of the services it starts after. */
    readonly after: readonly string[];
    /** Behind a profile, so the file itself does not start it by default. */
    readonly optional: boolean;
    readonly notes: readonly StackNote[];
}

export interface StackPlan {
    readonly services: readonly StackService[];
    /** Variables the file expects from outside and gives no value for. */
    readonly needs: readonly { readonly key: string; readonly secret: boolean }[];
    /** Files beside it that it names, by their path in the repository. */
    readonly reads: readonly string[];
}

/** The file cannot be read as a Compose file at all. */
export class StackFileError extends Error {
    public constructor(public readonly reason: "yaml" | "empty" | "large" | "many" | "other") {
        super(reason);
    }
}

export interface StackInput {
    readonly text: string;
    /** The folder of the repository the file is in; null for a pasted file, which
     *  has nothing beside it. */
    readonly directory: string | null;
    /** Text files of the repository, by path. A path it does not hold is a folder
     *  or a file that is not there. */
    readonly files?: ReadonlyMap<string, string>;
    /** Values given for what the file leaves open. */
    readonly values?: Readonly<Record<string, string>>;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
const scalar = (value: unknown): string | null =>
    typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : null;

/** A variable nobody should read over a shoulder, going by its name. */
export const secretName = (key: string): boolean =>
    /(pass(word|wd|phrase)?|secret|token|credential|private_?key|api_?key|access_?key|encryption_?key|_salt|_dsn)$/i.test(
        key
    );

/** `${NAME}` and its defaults, `$NAME`, and `$$` for a plain dollar, the way the
 *  tool reads them. Every name asked for goes to `ask`. */
export function interpolate(text: string, ask: (name: string, required: boolean) => string | null): string {
    let out = "";
    for (let at = 0; at < text.length; at += 1) {
        if (text[at] !== "$") {
            out += text[at];
            continue;
        }
        if (text[at + 1] === "$") {
            out += "$";
            at += 1;
            continue;
        }
        const bare = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(at + 1))?.[0];
        if (bare) {
            out += ask(bare, true) ?? "";
            at += bare.length;
            continue;
        }
        const end = text[at + 1] === "{" ? closing(text, at + 2) : -1;
        const inside = end < 0 ? null : /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([\s\S]*))?$/.exec(text.slice(at + 2, end));
        if (!inside) {
            out += "$";
            continue;
        }
        const [, name = "", rule = "", rest = ""] = inside;
        const value = ask(name, rule === "" || rule.endsWith("?"));
        const given = value !== null && !(rule.startsWith(":") && value === "");
        if (rule.endsWith("-")) out += given ? value : interpolate(rest, ask);
        else if (rule.endsWith("+")) out += given ? interpolate(rest, ask) : "";
        else out += value ?? "";
        at = end;
    }
    return out;
}

/** Where the brace opened just before `from` closes, or -1. */
function closing(text: string, from: number): number {
    let depth = 1;
    for (let at = from; at < text.length; at += 1) {
        if (text[at] === "{" && text[at - 1] === "$") depth += 1;
        else if (text[at] === "}" && --depth === 0) return at;
    }
    return -1;
}

/** A command written as one line, split the way a shell would. */
export function splitCommand(line: string): string[] {
    const words: string[] = [];
    let word: string | null = null;
    let quote = "";
    for (let at = 0; at < line.length; at += 1) {
        const char = line[at] as string;
        if (quote) {
            if (char === quote) quote = "";
            else if (char === "\\" && quote === '"' && /["\\$`]/.test(line[at + 1] ?? "")) word += line[++at] as string;
            else word += char;
        } else if (char === "'" || char === '"') {
            quote = char;
            word ??= "";
        } else if (char === "\\" && at + 1 < line.length) {
            const next = line[++at] as string;
            if (next !== "\n") word = (word ?? "") + next;
        } else if (/\s/.test(char)) {
            if (word !== null) words.push(word);
            word = null;
        } else word = (word ?? "") + char;
    }
    if (word !== null) words.push(word);
    return words;
}

function commandOf(value: unknown): string[] | null {
    if (value === undefined || value === null) return null;
    const words = Array.isArray(value)
        ? value.map((part) => scalar(part) ?? "")
        : splitCommand(scalar(value) ?? "");
    return words.length > 0 ? words : null;
}

/** "1m30s" in whole seconds, never under one. */
function seconds(value: unknown): number | undefined {
    const text = scalar(value);
    if (!text) return undefined;
    const units: Record<string, number> = { h: 3600, m: 60, s: 1, ms: 0.001, us: 0.000001 };
    let total = 0;
    for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|us|h|m|s)/g))
        total += Number(amount) * (units[unit as string] ?? 0);
    return total > 0 ? Math.max(1, Math.round(total)) : undefined;
}

/** "512m" or "1.5gb" in MB. */
function megabytes(value: unknown): number | null {
    const match = /^(\d+(?:\.\d+)?)\s*([bkmgt]?)b?$/i.exec(scalar(value)?.trim() ?? "");
    if (!match) return null;
    const power = { "": 0, b: 0, k: 1, m: 2, g: 3, t: 4 }[(match[2] ?? "").toLowerCase()] ?? 0;
    const mb = Math.round((Number(match[1]) * 1024 ** power) / 1024 ** 2);
    return mb > 0 ? mb : null;
}

/** A path written in the file as one from the top of the repository, or null when
 *  it leaves it. */
export function repositoryPath(directory: string, path: string): string | null {
    const parts: string[] = directory ? directory.split("/") : [];
    for (const part of path.replace(/\\/g, "/").split("/")) {
        if (part === "" || part === ".") continue;
        if (part !== "..") parts.push(part);
        else if (parts.pop() === undefined) return null;
    }
    return parts.join("/");
}

/** Ports nobody opens in a browser: databases, queues, mail and remote access. */
const NOT_WEB = new Set([
    21, 22, 25, 53, 110, 143, 389, 465, 587, 636, 993, 995, 1433, 1521, 1883, 2181, 3306, 5432, 5433, 5672, 6379, 6380,
    8883, 9042, 9092, 11211, 25565, 26257, 27017, 27018, 33060
]);

interface Port {
    readonly container: number;
    /** Published to more than the machine itself. */
    readonly open: boolean;
    readonly tcp: boolean;
}

function portOf(entry: unknown): Port | null {
    if (isObject(entry)) {
        const container = Number(scalar(entry.target));
        if (!Number.isInteger(container) || container < 1 || container > 65_535) return null;
        const ip = scalar(entry.host_ip) ?? "";
        return { container, open: !/^(127\.|\[?::1)/.test(ip), tcp: entry.protocol !== "udp" };
    }
    const match = /^(?:(.*):)?(?:[\d-]*:)?(\d+)(?:-\d+)?(?:\/(\w+))?$/.exec(scalar(entry)?.trim() ?? "");
    const container = Number(match?.[2]);
    if (!match || container < 1 || container > 65_535) return null;
    return { container, open: !/^(127\.|\[?::1)/.test(match[1] ?? ""), tcp: match[3] !== "udp" };
}

/** What a service can say that a service here has no setting for. Anything outside
 *  both this and what is read below is a field nobody would miss, or a new one. */
const IGNORED = [
    "blkio_config", "cap_add", "cap_drop", "cgroup", "configs", "devices", "dns", "extends", "external_links",
    "extra_hosts", "gpus", "init", "ipc", "links", "mac_address", "network_mode", "pid", "post_start", "pre_stop",
    "privileged", "read_only", "runtime", "secrets", "security_opt", "shm_size", "stop_signal", "sysctls", "tmpfs",
    "ulimits", "user", "volumes_from", "working_dir"
];

interface Reading {
    readonly input: StackInput;
    readonly reads: Set<string>;
    readonly needs: Map<string, boolean>;
    readonly lookup: (name: string) => string | null;
}

/** Fill in every text of the file, the names of its keys left as they are. */
function filled(value: unknown, ask: (name: string, required: boolean) => string | null): unknown {
    if (typeof value === "string") return value.includes("$") ? interpolate(value, ask) : value;
    if (Array.isArray(value)) return value.map((entry) => filled(entry, ask));
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, filled(entry, ask)]));
}

/** `KEY: value` or `- KEY=value`. A key with no value comes from outside. */
function pairs(value: unknown, reading: Reading): Record<string, string> {
    const out: Record<string, string> = {};
    const put = (key: string, given: string | null) => {
        const found = given ?? reading.lookup(key);
        if (found === null) reading.needs.set(key, true);
        else out[key] = found;
    };
    if (isObject(value)) for (const [key, entry] of Object.entries(value)) put(key, scalar(entry));
    else
        for (const entry of list(value)) {
            const text = scalar(entry) ?? "";
            const at = text.indexOf("=");
            if (text) put(at < 0 ? text : text.slice(0, at), at < 0 ? null : text.slice(at + 1));
        }
    return out;
}

function variablesOf(service: Json, reading: Reading, notes: StackNote[]): StackVariable[] {
    const { directory, files } = reading.input;
    const out: Record<string, string> = {};
    for (const entry of list(service.env_file)) {
        const path = scalar(isObject(entry) ? entry.path : entry);
        if (!path) continue;
        const at = directory === null ? null : repositoryPath(directory, path);
        if (at) reading.reads.add(at);
        const text = at === null ? undefined : files?.get(at);
        if (text !== undefined)
            for (const pair of parseDotEnv(text, { escapes: true })) out[pair.key] = pair.value;
        else if (!isObject(entry) || entry.required !== false) notes.push({ code: "fileMissing", path });
    }
    Object.assign(out, pairs(service.environment, reading));
    return Object.entries(out).map(([key, value]) => ({ key, value, isSecret: secretName(key) || /:\/\/[^/\s]*:[^/\s]+@/.test(value) }));
}

/** A volume's own name out of the folder it is mounted at. */
const volumeName = (text: string): string =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(-40)
        .replace(/^-+/, "") || "data";

function mountsOf(service: Json, name: string, reading: Reading, notes: StackNote[]) {
    const { directory, files } = reading.input;
    const volumes: { name: string; mountPath: string; shared: string | null }[] = [];
    const mounted: { path: string; content: string }[] = [];
    for (const entry of list(service.volumes)) {
        let source: string | null;
        let target: string | null;
        if (isObject(entry)) {
            if (entry.type === "tmpfs") continue;
            source = scalar(entry.source);
            target = scalar(entry.target);
        } else {
            const parts = (scalar(entry) ?? "").split(":");
            source = parts.length > 1 ? (parts[0] ?? null) : null;
            target = (parts.length > 1 ? parts[1] : parts[0]) ?? null;
        }
        if (!target?.startsWith("/")) continue;
        const mountPath = target.length > 1 ? target.replace(/\/+$/, "") : target;
        const keep = (label: string, shared: string | null = null) =>
            volumes.push({ name: `${name}-${volumeName(label)}`.slice(0, 64), mountPath, shared });
        if (!source) {
            keep(mountPath);
        } else if (/^[~/]/.test(source) || /^[A-Za-z]:/.test(source)) {
            notes.push({ code: "hostPath", path: source });
        } else if (!source.startsWith(".")) {
            keep(source, source);
        } else {
            const at = directory === null ? null : repositoryPath(directory, source);
            if (at) reading.reads.add(at);
            const content = at === null ? undefined : files?.get(at);
            if (content !== undefined && !filePathProblem(mountPath) && !fileContentProblem(content))
                mounted.push({ path: mountPath, content });
            else if (/\.[A-Za-z0-9]{1,8}$/.test(mountPath)) notes.push({ code: "fileMissing", path: source });
            else {
                keep(mountPath);
                notes.push({ code: "folder", path: source, target: mountPath });
            }
        }
    }
    return { volumes, files: mounted };
}

function buildOf(service: Json, reading: Reading): StackService["build"] | StackProblem | null {
    if (service.build === undefined || service.build === null) return null;
    const build = isObject(service.build) ? service.build : { context: service.build };
    const { directory } = reading.input;
    if (directory === null) return "needsRepository";
    const context = scalar(build.context) ?? ".";
    if (/^(https?|git|ssh):|^git@/.test(context) || build.dockerfile_inline !== undefined) return "context";
    const at = repositoryPath(directory, context);
    const dockerfile = repositoryPath("", scalar(build.dockerfile) ?? "Dockerfile");
    if (at === null || !dockerfile || /^[~/]/.test(context)) return "context";
    return {
        directory: at,
        dockerfile,
        target: scalar(build.target) ?? "",
        args: pairs(build.args, reading)
    };
}

function healthOf(value: unknown): StackService["healthcheck"] {
    if (!isObject(value) || value.disable === true) return null;
    const test = Array.isArray(value.test)
        ? value.test.map((part) => scalar(part) ?? "")
        : scalar(value.test)
          ? ["CMD-SHELL", scalar(value.test) as string]
          : [];
    if (test.length < 2 || test[0] === "NONE") return null;
    const retries = Number(scalar(value.retries));
    const interval = seconds(value.interval);
    const start = seconds(value.start_period);
    return {
        test,
        ...(interval ? { intervalSeconds: interval } : {}),
        ...(Number.isInteger(retries) && retries > 0 ? { retries } : {}),
        ...(start ? { startPeriodSeconds: start } : {})
    };
}

function restartOf(service: Json): StackService["restart"] {
    const text = scalar(service.restart);
    const failed = /^on-failure(?::(\d+))?$/.exec(text ?? "");
    if (failed) return { policy: "on-failure", retries: Math.min(100, Number(failed[1] ?? 10)) || 10 };
    // YAML reads a bare `no` as false.
    return { policy: text === "no" || text === "false" ? "never" : "always", retries: 10 };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Read the file. Throws a `StackFileError` when it is not one. */
export function readStack(input: StackInput): StackPlan {
    if (new TextEncoder().encode(input.text).length > MAX_STACK_BYTES) throw new StackFileError("large");
    let raw: unknown;
    try {
        raw = parse(input.text, { merge: true });
    } catch {
        throw new StackFileError("yaml");
    }
    if (!isObject(raw)) throw new StackFileError("yaml");
    if (!isObject(raw.services)) throw new StackFileError("other");
    const beside =
        input.directory === null
            ? undefined
            : input.files?.get(repositoryPath(input.directory, ".env") ?? "");
    const defaults = new Map(
        parseDotEnv(beside ?? "", { escapes: true }).map((pair) => [pair.key, pair.value] as const)
    );
    const needs = new Map<string, boolean>();
    const lookup = (name: string): string | null => {
        const given = input.values && Object.hasOwn(input.values, name) ? input.values[name] : undefined;
        return given ?? defaults.get(name) ?? null;
    };
    const ask = (name: string, required: boolean): string | null => {
        const value = lookup(name);
        if (value === null && required) needs.set(name, true);
        return value;
    };
    const reading: Reading = { input, reads: new Set(), needs, lookup };
    if (input.directory !== null) reading.reads.add(repositoryPath(input.directory, ".env") ?? ".env");

    const entries = Object.entries(filled(raw.services, ask) as Json);
    if (entries.length === 0) throw new StackFileError("empty");
    if (entries.length > MAX_STACK_SERVICES) throw new StackFileError("many");

    const once = new Set<string>();
    const mountedBy = new Map<string, number>();
    const read = entries.map(([key, value]) => {
        const service = isObject(value) ? value : {};
        const notes: StackNote[] = [];
        const name = key
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
        const build = buildOf(service, reading);
        const image = scalar(service.image)?.trim() || null;
        const entrypoint = commandOf(service.entrypoint);
        const command = commandOf(service.command);
        const mounts = mountsOf(service, name, reading, notes);
        for (const volume of mounts.volumes)
            if (volume.shared) mountedBy.set(volume.shared, (mountedBy.get(volume.shared) ?? 0) + 1);
        const ports = list(service.ports).flatMap((entry) => portOf(entry) ?? []);
        const exposed = list(service.expose).flatMap((entry) => portOf(entry) ?? []);
        const main = ports.find((port) => port.tcp && port.open && !NOT_WEB.has(port.container)) ?? ports[0] ?? exposed[0];
        const others = ports.filter((port) => port.container !== main?.container);
        if (others.length > 0)
            notes.push({ code: "ports", ports: others.map((port) => `${port.container}${port.tcp ? "" : "/udp"}`).join(", ") });
        const after: string[] = [];
        for (const [other, how] of isObject(service.depends_on)
            ? Object.entries(service.depends_on)
            : list(service.depends_on).map((entry) => [scalar(entry) ?? "", null] as const)) {
            after.push(other);
            if (isObject(how) && how.condition === "service_completed_successfully") once.add(other);
        }
        const deploy = isObject(service.deploy) ? service.deploy : {};
        const resources = isObject(deploy.resources) && isObject(deploy.resources.limits) ? deploy.resources.limits : {};
        const copies = Number(scalar(deploy.replicas) ?? scalar(service.scale));
        const cpus = Number(scalar(resources.cpus) ?? scalar(service.cpus));
        const ignored = IGNORED.filter((field) => {
            const given = service[field];
            return given !== undefined && given !== null && given !== false && !(Array.isArray(given) && given.length === 0);
        });
        if (ignored.length > 0) notes.push({ code: "ignored", fields: ignored.join(", ") });
        if (name !== key) notes.push({ code: "renamed", name });
        const variables = variablesOf(service, reading, notes);
        const problem: StackProblem | null = privateNameProblem(name)
            ? "name"
            : typeof build === "string"
              ? build
              : !build && !image
                ? "noSource"
                : [...(entrypoint ?? []), ...(command ?? [])].some((part) => CONTROL.test(part))
                  ? "command"
                  : null;
        return {
            key,
            name,
            problem,
            image,
            build: typeof build === "string" ? null : build,
            entrypoint,
            command,
            port: main?.container ?? null,
            web: Boolean(main && main.tcp && main.open && ports.includes(main) && !NOT_WEB.has(main.container)),
            variables,
            mounts,
            healthcheck: healthOf(service.healthcheck),
            restart: restartOf(service),
            replicas: Number.isInteger(copies) && copies > 1 ? Math.min(10, copies) : 1,
            cpuLimit: cpus > 0 ? cpus : null,
            memoryLimitMb: megabytes(resources.memory) ?? megabytes(service.mem_limit),
            after,
            optional: list(service.profiles).length > 0,
            notes
        };
    });
    const known = new Set(read.map((service) => service.key));
    return {
        services: read.map(({ mounts, ...service }) => ({
            ...service,
            after: service.after.filter((other) => known.has(other) && other !== service.key),
            volumes: mounts.volumes.map((volume) => ({ name: volume.name, mountPath: volume.mountPath })),
            files: mounts.files,
            notes: [
                ...service.notes,
                ...mounts.volumes.flatMap((volume): StackNote[] =>
                    volume.shared && (mountedBy.get(volume.shared) ?? 0) > 1
                        ? [{ code: "sharedVolume", volume: volume.shared }]
                        : []
                ),
                ...(once.has(service.key) ? [{ code: "runsOnce" } as const] : [])
            ]
        })),
        needs: [...needs.keys()].map((key) => ({ key, secret: secretName(key) })),
        reads: [...reading.reads].filter(Boolean)
    };
}

/** The services in the order they start: each group once the one before is up. A
 *  circle, which the tool refuses, starts together at the end. */
export function startOrder<T extends { readonly key: string; readonly after: readonly string[] }>(
    services: readonly T[]
): T[][] {
    const groups: T[][] = [];
    let left = [...services];
    while (left.length > 0) {
        const waiting = new Set(left.map((service) => service.key));
        const ready = left.filter((service) => !service.after.some((other) => waiting.has(other)));
        const group = ready.length > 0 ? ready : left;
        groups.push(group);
        left = left.filter((service) => !group.includes(service));
    }
    return groups;
}

/** Which services each one needs to reach: those it starts after, and those its
 *  variables or commands name. */
export function reaches(service: StackService, all: readonly StackService[]): string[] {
    const text = [...service.variables.map((entry) => entry.value), ...(service.command ?? []), ...service.files.map((file) => file.content)].join("\n");
    return all
        .filter((other) => other.key !== service.key)
        .filter(
            (other) =>
                service.after.includes(other.key) ||
                new RegExp(`(^|[^A-Za-z0-9_.-])${other.name}($|[^A-Za-z0-9_-])`, "m").test(text)
        )
        .map((other) => other.key);
}
