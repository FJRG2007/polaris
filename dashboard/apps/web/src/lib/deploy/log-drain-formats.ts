/**
 * One batch of log lines as each kind of receiver takes it: the address, the
 * headers and the body. Pure, so what is sent can be asserted.
 *
 * The shapes are the receivers' own documented ones: Loki's push API, Datadog's
 * logs intake v2, Axiom's edge ingest, Better Stack's HTTP source and the
 * OpenTelemetry protocol over HTTP with JSON. Anything else is sent a plain JSON
 * array.
 */

import type { LogDrainConfig } from "@polaris/core";

/** A line on its way out, with the names of where it came from. */
export interface DrainLine {
    readonly stamp: string;
    readonly text: string;
    readonly project: string;
    readonly environment: string;
    readonly service: string;
    readonly container: string;
}

export interface DrainRequest {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly body: string;
}

/** Nanoseconds since 1970 of a docker stamp, as the decimal string Loki and
 *  OpenTelemetry both want: a number that size loses its last digits. */
export function stampNanos(stamp: string): string {
    const [whole = "", fraction = ""] = stamp.replace(/Z$/, "").split(".");
    const seconds = Date.parse(`${whole}Z`);
    if (Number.isNaN(seconds)) return "0";
    return (
        BigInt(seconds) * 1_000_000n +
        BigInt(fraction.padEnd(9, "0").slice(0, 9).replace(/\D/g, "0"))
    ).toString();
}

/** The address with the receiver's own path when only its host was typed. */
function withPath(address: string, path: string): string {
    const url = new URL(address);
    const typed = url.pathname.replace(/\/+$/, "");
    if (!typed.endsWith(path)) url.pathname = `${typed}${path}`;
    return url.href;
}

/** Lines of one container together, which is how Loki and OpenTelemetry group. */
function byContainer(lines: readonly DrainLine[]): DrainLine[][] {
    const groups = new Map<string, DrainLine[]>();
    for (const line of lines) {
        const key = [line.environment, line.service, line.container].join("\n");
        const group = groups.get(key);
        if (group) group.push(line);
        else groups.set(key, [line]);
    }
    return [...groups.values()];
}

function signIn(
    config: { username?: string; header?: string },
    token: string | null
): Record<string, string> {
    if (!token) return {};
    if (config.header) return { [config.header]: token };
    if (config.username) {
        const pair = Buffer.from(`${config.username}:${token}`, "utf8").toString("base64");
        return { authorization: `Basic ${pair}` };
    }
    return { authorization: `Bearer ${token}` };
}

export function drainRequest(
    config: LogDrainConfig,
    token: string | null,
    lines: readonly DrainLine[]
): DrainRequest {
    const json = { "content-type": "application/json", "user-agent": "Polaris/1.0 (+logs)" };
    switch (config.kind) {
        case "loki":
            return {
                url: withPath(config.url, "/loki/api/v1/push"),
                headers: { ...json, ...signIn(config, token) },
                body: JSON.stringify({
                    streams: byContainer(lines).map((group) => {
                        const { project, environment, service, container } = group[0]!;
                        return {
                            // `service_name` is the label Loki's own explorer groups by.
                            stream: { project, environment, service_name: service, container },
                            values: group.map((line) => [stampNanos(line.stamp), line.text])
                        };
                    })
                })
            };
        case "datadog":
            return {
                url: `https://http-intake.logs.${config.site}/api/v2/logs`,
                headers: { ...json, "dd-api-key": token ?? "" },
                body: JSON.stringify(
                    lines.map((line) => ({
                        ddsource: "polaris",
                        ddtags: `project:${tag(line.project)},env:${tag(line.environment)}`,
                        hostname: line.container,
                        service: line.service,
                        timestamp: line.stamp,
                        message: line.text
                    }))
                )
            };
        case "axiom":
            return {
                url: `https://${config.region}.aws.edge.axiom.co/v1/ingest/${encodeURIComponent(config.dataset)}?timestamp-field=time`,
                headers: { ...json, ...signIn({}, token) },
                body: JSON.stringify(lines.map(plain))
            };
        case "betterstack":
            return {
                url: config.url,
                headers: { ...json, ...signIn({}, token) },
                body: JSON.stringify(
                    lines.map((line) => {
                        const { time, ...rest } = plain(line);
                        return { dt: time, ...rest };
                    })
                )
            };
        case "otlp":
            return {
                url: withPath(config.url, "/v1/logs"),
                headers: { ...json, ...signIn(config, token) },
                body: JSON.stringify({
                    resourceLogs: byContainer(lines).map((group) => {
                        const { project, environment, service, container } = group[0]!;
                        return {
                            resource: {
                                attributes: [
                                    attribute("service.name", service),
                                    attribute("service.namespace", project),
                                    attribute("deployment.environment.name", environment),
                                    attribute("container.name", container)
                                ]
                            },
                            scopeLogs: [
                                {
                                    scope: { name: "polaris" },
                                    logRecords: group.map((line) => ({
                                        timeUnixNano: stampNanos(line.stamp),
                                        observedTimeUnixNano: stampNanos(line.stamp),
                                        body: { stringValue: line.text }
                                    }))
                                }
                            ]
                        };
                    })
                })
            };
        case "json":
            return {
                url: config.url,
                headers: { ...json, ...signIn(config, token) },
                body: JSON.stringify(lines.map(plain))
            };
    }
}

function plain(line: DrainLine) {
    return {
        time: line.stamp,
        message: line.text,
        project: line.project,
        environment: line.environment,
        service: line.service,
        container: line.container
    };
}

function attribute(key: string, value: string) {
    return { key, value: { stringValue: value } };
}

/** A Datadog tag's value: a comma would start another tag. */
function tag(value: string): string {
    return value.replace(/[,\s]+/g, "_");
}
