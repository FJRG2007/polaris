/**
 * The monitor dialog's values: what each "what do you want to watch" answer
 * starts from, and how the typed text becomes what the schema reads. Pure, so
 * "paste an address, save" is asserted in a test.
 */

import type { MonitorView } from "./views";
import { DEFAULT_CERT_WARN_DAYS, DEFAULT_FAIL_AFTER, type CheckKind } from "./checks";

export const SUBJECTS = [
    "website",
    "app",
    "server",
    "port",
    "dns",
    "certificate",
    "job",
    "grpc",
    "metrics",
    "game",
    "database",
    "container",
    "group"
] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_KIND: Record<Subject, CheckKind> = {
    website: "http",
    app: "http",
    server: "icmp",
    port: "tcp",
    dns: "dns",
    certificate: "tls",
    job: "push",
    grpc: "grpc",
    metrics: "prometheus",
    game: "game",
    database: "database",
    container: "container",
    group: "group"
};

export interface MonitorValues {
    kind: CheckKind;
    componentId: string;
    name: string;
    /** Comma separated, as typed. */
    tags: string;
    /** `datetime-local` values; empty for no window. */
    maintenanceStartsAt: string;
    maintenanceEndsAt: string;
    target: string;
    port: string;
    expectStatus: string;
    keyword: string;
    keywordAbsent: boolean;
    jsonPath: string;
    jsonExpect: string;
    expectHeader: string;
    method: string;
    variant: string;
    /** Comma separated places; empty is this Polaris. */
    locations: string;
    headers: string;
    requestBody: string;
    followRedirects: boolean;
    maxLatencyMs: string;
    certWarnDays: string;
    dnsType: string;
    dnsExpect: string;
    intervalSec: string;
    timeoutSec: string;
    graceSec: string;
    failAfter: string;
    enabled: boolean;
}

export function monitorValues(
    check: MonitorView | null,
    componentId: string,
    kind: CheckKind = "http"
): MonitorValues {
    const held = (check?.kind as CheckKind | undefined) ?? kind;
    return {
        kind: held,
        componentId,
        name: check?.name ?? "",
        tags: check?.tags.join(", ") ?? "",
        maintenanceStartsAt: localMoment(check?.maintenanceStartsAt ?? null),
        maintenanceEndsAt: localMoment(check?.maintenanceEndsAt ?? null),
        target: check?.target ?? "",
        port: check?.port?.toString() ?? "",
        expectStatus: check?.expectStatus?.toString() ?? "",
        keyword: check?.keyword ?? "",
        keywordAbsent: check?.keywordAbsent ?? false,
        jsonPath: check?.jsonPath ?? "",
        jsonExpect: check?.jsonExpect ?? "",
        expectHeader: check?.expectHeader ?? "",
        method: check?.method ?? "GET",
        locations: check?.locations.join(",") ?? "",
        variant:
            check?.variant || (held === "grpc" ? "tls" : held === "game" ? "java" : held === "group" ? "all" : ""),
        headers: check?.headers ?? "",
        requestBody: check?.requestBody ?? "",
        followRedirects: check?.followRedirects ?? true,
        maxLatencyMs: check?.maxLatencyMs?.toString() ?? "",
        certWarnDays: check
            ? (check.certWarnDays?.toString() ?? "")
            : DEFAULT_CERT_WARN_DAYS.toString(),
        dnsType: check?.dnsType ?? "A",
        dnsExpect: check?.dnsExpect ?? "",
        intervalSec: (check?.intervalSec ?? (held === "push" ? 300 : 60)).toString(),
        timeoutSec: ((check?.timeoutMs ?? 10_000) / 1000).toString(),
        graceSec: (check?.graceSec ?? 60).toString(),
        failAfter: (check?.failAfter ?? DEFAULT_FAIL_AFTER).toString(),
        enabled: check?.enabled ?? true
    };
}

/** An instant as a `datetime-local` input holds it, in the reader's zone. */
function localMoment(at: string | null): string {
    if (!at) return "";
    const date = new Date(at);
    const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
    return shifted.toISOString().slice(0, 16);
}

/** Back to an instant; the browser reads a zoneless value as local time. */
const instant = (value: string) => (value ? new Date(value).toISOString() : null);

const optional = (text: string) => (text.trim() === "" ? null : text.trim());

/** The values as the schema reads them, only the fields this kind uses. */
export function monitorPayload(
    id: string | null,
    values: MonitorValues
): Record<string, unknown> {
    const base = {
        id,
        componentId: values.componentId || null,
        name: values.name,
        tags: values.tags.split(",").filter((tag) => tag.trim() !== ""),
        maintenanceStartsAt: instant(values.maintenanceStartsAt),
        maintenanceEndsAt: instant(values.maintenanceEndsAt),
        kind: values.kind,
        intervalSec: values.intervalSec.trim(),
        timeoutMs:
            values.timeoutSec.trim() === "" ? "" : Math.round(Number(values.timeoutSec) * 1000),
        failAfter: values.failAfter.trim(),
        enabled: values.enabled,
        locations: values.locations.split(",").filter(Boolean)
    };
    const target = values.target.trim();
    const maxLatencyMs = optional(values.maxLatencyMs);
    const certWarnDays = optional(values.certWarnDays);
    switch (values.kind) {
        case "http":
            return {
                ...base,
                target,
                expectStatus: optional(values.expectStatus),
                keyword: values.keyword,
                keywordAbsent: values.keywordAbsent,
                jsonPath: values.jsonPath,
                jsonExpect: values.jsonExpect,
                expectHeader: values.expectHeader,
                method: values.method,
                headers: values.headers,
                requestBody: values.requestBody,
                followRedirects: values.followRedirects,
                maxLatencyMs,
                certWarnDays
            };
        case "tcp":
            return { ...base, target, port: values.port.trim(), maxLatencyMs };
        case "ping":
            return { ...base, target, port: values.port.trim() || 443, maxLatencyMs };
        case "icmp":
            return { ...base, target, maxLatencyMs };
        case "tls":
            return { ...base, target, port: values.port.trim() || 443, certWarnDays };
        case "dns":
            return { ...base, target, dnsType: values.dnsType, dnsExpect: values.dnsExpect };
        case "push":
            return { ...base, graceSec: values.graceSec.trim() };
        case "grpc":
            return {
                ...base,
                target,
                port: values.port.trim() || 443,
                keyword: values.keyword,
                variant: values.variant,
                maxLatencyMs
            };
        case "prometheus":
            return { ...base, target, jsonPath: values.jsonPath, jsonExpect: values.jsonExpect };
        case "game":
            return {
                ...base,
                target,
                port: values.port.trim() || (values.variant === "bedrock" ? 19132 : values.variant === "steam" ? 27015 : 25565),
                variant: values.variant,
                maxLatencyMs
            };
        case "group":
            return { ...base, target, variant: values.variant };
        case "database":
        case "container":
            return { ...base, target };
    }
}
