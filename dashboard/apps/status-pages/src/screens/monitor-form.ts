/**
 * The monitor dialog's values: what each "what do you want to watch" answer
 * starts from, and how the typed text becomes what the schema reads. Pure, so
 * "paste an address, save" is asserted in a test.
 */

import type { CheckView } from "../lib/manage";
import { DEFAULT_CERT_WARN_DAYS, DEFAULT_FAIL_AFTER, type CheckKind } from "../model/checks";

export const SUBJECTS = [
    "website",
    "app",
    "server",
    "port",
    "dns",
    "certificate",
    "job"
] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_KIND: Record<Subject, CheckKind> = {
    website: "http",
    app: "http",
    server: "icmp",
    port: "tcp",
    dns: "dns",
    certificate: "tls",
    job: "push"
};

export interface MonitorValues {
    kind: CheckKind;
    componentId: string;
    componentName: string;
    target: string;
    port: string;
    expectStatus: string;
    keyword: string;
    keywordAbsent: boolean;
    jsonPath: string;
    jsonExpect: string;
    method: string;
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
    check: CheckView | null,
    componentId: string,
    kind: CheckKind = "http"
): MonitorValues {
    const held = (check?.kind as CheckKind | undefined) ?? kind;
    return {
        kind: held,
        componentId,
        componentName: "",
        target: check?.target ?? "",
        port: check?.port?.toString() ?? "",
        expectStatus: check?.expectStatus?.toString() ?? "",
        keyword: check?.keyword ?? "",
        keywordAbsent: check?.keywordAbsent ?? false,
        jsonPath: check?.jsonPath ?? "",
        jsonExpect: check?.jsonExpect ?? "",
        method: check?.method ?? "GET",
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

const optional = (text: string) => (text.trim() === "" ? null : text.trim());

/** The values as the schema reads them, only the fields this kind uses. */
export function monitorPayload(
    pageId: string,
    id: string | null,
    values: MonitorValues
): Record<string, unknown> {
    const base = {
        id,
        pageId,
        componentId: values.componentId || null,
        componentName: values.componentName,
        kind: values.kind,
        intervalSec: values.intervalSec.trim(),
        timeoutMs:
            values.timeoutSec.trim() === "" ? "" : Math.round(Number(values.timeoutSec) * 1000),
        failAfter: values.failAfter.trim(),
        enabled: values.enabled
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
    }
}
