/**
 * The parts of the newer kinds that need no socket: the gRPC health messages,
 * reading a figure out of a Prometheus page, and how a group adds up. Pure.
 */

/** Kinds judged from what Polaris already holds, with nothing dialed. */
export const INTERNAL_KINDS = ["group", "database", "container"] as const;
export type InternalKind = (typeof INTERNAL_KINDS)[number];
export const isInternal = (kind: string): kind is InternalKind =>
    (INTERNAL_KINDS as readonly string[]).includes(kind);

export const GAME_EDITIONS = ["java", "bedrock", "steam"] as const;
export type GameEdition = (typeof GAME_EDITIONS)[number];
export const MAX_GROUP_MEMBERS = 50;

/** A `grpc.health.v1.HealthCheckRequest` for `service`, framed for HTTP/2. */
export function grpcHealthRequest(service: string): Buffer {
    const name = Buffer.from(service, "utf8").subarray(0, 127);
    // Field 1, length-delimited; an empty name is the whole server.
    const message = name.length
        ? Buffer.concat([Buffer.from([0x0a, name.length]), name])
        : Buffer.alloc(0);
    const frame = Buffer.alloc(5);
    frame.writeUInt32BE(message.length, 1);
    return Buffer.concat([frame, message]);
}

/** Whether a framed `HealthCheckResponse` says SERVING (field 1, value 1). */
export function grpcServing(body: Buffer): boolean {
    if (body.length < 5 || body[0] !== 0) return false;
    const message = body.subarray(5, 5 + body.readUInt32BE(1));
    return message.length >= 2 && message[0] === 0x08 && message[1] === 1;
}

const RULE = /^(<=|>=|==|!=|<|>)\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/i;
const SELECTOR = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?$/;
const LABEL = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"/g;

export const isMetricRule = (rule: string) => RULE.test(rule.trim());
export const isMetricSelector = (selector: string) => SELECTOR.test(selector.trim());

const labelsOf = (text: string) =>
    new Map([...text.matchAll(LABEL)].map((found) => [found[1]!, found[2]!]));

/** The value of every series the selector names in a Prometheus text page. */
export function metricValues(page: string, selector: string): number[] {
    const asked = SELECTOR.exec(selector.trim());
    if (!asked) return [];
    const [, name, wanted = ""] = asked;
    const required = [...labelsOf(wanted)];
    const values: number[] = [];
    for (const line of page.split("\n")) {
        if (!line.startsWith(name!)) continue;
        const rest = line.slice(name!.length);
        if (!/^[{ \t]/.test(rest)) continue;
        const close = rest.startsWith("{") ? rest.lastIndexOf("}") : -1;
        const labels = labelsOf(close > 0 ? rest.slice(1, close) : "");
        if (required.some(([key, value]) => labels.get(key) !== value)) continue;
        const value = Number(rest.slice(close + 1).trim().split(/\s+/)[0]);
        if (!Number.isNaN(value)) values.push(value);
    }
    return values;
}

/** Whether every matching series satisfies the rule; none matching is a no. */
export function metricHolds(page: string, selector: string, rule: string): boolean {
    const read = RULE.exec(rule.trim());
    const values = metricValues(page, selector);
    if (!read || values.length === 0) return false;
    const limit = Number(read[2]);
    const holds: Record<string, (value: number) => boolean> = {
        "<": (value) => value < limit,
        "<=": (value) => value <= limit,
        ">": (value) => value > limit,
        ">=": (value) => value >= limit,
        "==": (value) => value === limit,
        "!=": (value) => value !== limit
    };
    return values.every(holds[read[1]!]!);
}

/** The ids a group's target names. */
export const groupMembers = (target: string) =>
    [...new Set(target.split(",").map((id) => id.trim()).filter(Boolean))];

/**
 * How a group stands from its members' last results: null while none has one.
 * `all` is down when any member is; `any` only when none is up.
 */
export function groupUp(rule: string, statuses: readonly (string | null)[]): boolean | null {
    const known = statuses.filter((status) => status !== null);
    if (known.length === 0) return null;
    return rule === "any" ? known.includes("up") : !known.includes("down");
}
