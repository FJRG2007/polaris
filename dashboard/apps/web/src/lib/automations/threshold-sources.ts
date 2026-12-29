/**
 * What a threshold trigger can read: a registry of reading sources, each
 * belonging to a kind of subject (a server, a service, a UPS) that says which
 * subjects an account may watch.
 *
 * Built in are the readings Watch already samples and the UPS's. Anything
 * else - a NAS's disk temperatures, say - registers a kind and its sources
 * with `registerThresholdKind` from its own module, and the trigger, the
 * evaluator and the picker take it from here without a change.
 */

import { prisma } from "@polaris/db";
import { localMachineIdentity } from "@/lib/local-machine";
import { assertOwnsTarget } from "@/lib/watch-service";
import type { OptionsPage, PageRequest } from "@/lib/deploy-target-options";
import { alarmTargetOptions, upsOptions } from "@/lib/watch/alarm-target-options";
import {
    hostSubject,
    latestMetricValue,
    RECENT_SAMPLE_MS,
    serviceDiskGb,
    type MetricReading
} from "@/lib/watch/metric-reading";
import type { RunActor } from "./types";

export interface ThresholdSubject {
    readonly id: string;
    readonly name: string;
}

export interface ThresholdSource {
    /** `<kind>.<reading>`, as a trigger's config stores it. */
    readonly id: string;
    /** The unit the value is typed and judged in. */
    readonly unit: string;
    read(subjectId: string, now: number): Promise<MetricReading>;
}

export interface ThresholdKind {
    readonly kind: string;
    /** A page of the subjects this account may watch, for the picker - searched,
     *  continued from a cursor, or read back by id. */
    subjects(actor: RunActor, request: PageRequest): Promise<OptionsPage<ThresholdSubject>>;
    /** Checked on every evaluation: losing access stops the readings. */
    mayRead(actor: RunActor, subjectId: string): Promise<boolean>;
    readonly sources: readonly ThresholdSource[];
}

const KINDS = new Map<string, ThresholdKind>();

export function registerThresholdKind(kind: ThresholdKind): void {
    KINDS.set(kind.kind, kind);
}

export function thresholdKinds(): readonly ThresholdKind[] {
    return [...KINDS.values()];
}

/** The kind and source a stored source id names, or null when nothing provides it now. */
export function thresholdSource(
    id: string
): { kind: ThresholdKind; source: ThresholdSource } | null {
    const kind = KINDS.get(id.slice(0, id.indexOf(".")));
    const source = kind?.sources.find((entry) => entry.id === id);
    return kind && source ? { kind, source } : null;
}

async function owns(actor: RunActor, type: string, id: string): Promise<boolean> {
    return assertOwnsTarget(actor.id, type, id).then(
        () => true,
        () => false
    );
}

async function hostReading(hostId: string, metric: string, now: number): Promise<MetricReading> {
    const [host, identity] = await Promise.all([
        prisma.host.findUnique({
            where: { id: hostId },
            select: { id: true, dockerId: true, address: true }
        }),
        localMachineIdentity().catch(() => null)
    ]);
    return latestMetricValue(hostSubject(hostId, host, identity), metric, now);
}

const SAMPLED = ["cpu", "memory", "disk", "network_in", "network_out"] as const;

registerThresholdKind({
    kind: "host",
    subjects: async (actor, request) => {
        const page = await alarmTargetOptions(actor.id, "host", request);
        return { ...page, items: page.items.map(({ id, name }) => ({ id, name })) };
    },
    mayRead: (actor, id) => owns(actor, "host", id),
    sources: SAMPLED.map((metric) => ({
        id: `host.${metric}`,
        unit: metric.startsWith("network") ? "MB/s" : "%",
        read: (id, now) => hostReading(id, metric, now)
    }))
});

registerThresholdKind({
    kind: "app",
    subjects: (actor, request) => alarmTargetOptions(actor.id, "application", request),
    mayRead: (actor, id) => owns(actor, "application", id),
    sources: [
        ...SAMPLED.map(
            (metric): ThresholdSource => ({
                id: `app.${metric}`,
                unit: metric === "disk" ? "GB" : metric.startsWith("network") ? "MB/s" : "%",
                read: (id, now) =>
                    metric === "disk"
                        ? serviceDiskGb(id, now)
                        : latestMetricValue({ type: "app", id }, metric, now)
            })
        ),
        { id: "app.up", unit: "", read: appUpReading }
    ]
});

registerThresholdKind({
    kind: "domain",
    subjects: (actor, request) => alarmTargetOptions(actor.id, "domain", request),
    mayRead: (actor, id) => owns(actor, "domain", id),
    sources: [
        { id: "domain.up", unit: "", read: domainUpReading },
        { id: "domain.cert_days", unit: "d", read: domainCertReading }
    ]
});

/** Whether a service that should be running has reported lately: the same test
 *  Watch's "Service up" alarm makes. */
async function appUpReading(appId: string, now: number): Promise<MetricReading> {
    const app = await prisma.application.findUnique({
        where: { id: appId },
        select: { desiredState: true, asleepSince: true }
    });
    if (!app) return "subject not available";
    const at = new Date(now);
    // Stopped on purpose, or asleep until the next visit, is not down.
    if (app.desiredState !== "running" || app.asleepSince) return { value: 1, at };
    const sample = await prisma.metricSample.findFirst({
        where: { subjectType: "app", subjectId: appId },
        orderBy: { ts: "desc" },
        select: { ts: true }
    });
    return { value: sample && now - sample.ts.getTime() < RECENT_SAMPLE_MS ? 1 : 0, at };
}

/** A health probe older than this says nothing about the domain now. */
const PROBE_FRESH_MS = 15 * 60_000;

async function domainUpReading(domainId: string, now: number): Promise<MetricReading> {
    const domain = await prisma.domain.findUnique({
        where: { id: domainId },
        select: { healthStatus: true, healthCheckedAt: true }
    });
    const fresh =
        domain?.healthCheckedAt && now - domain.healthCheckedAt.getTime() < PROBE_FRESH_MS;
    if (!fresh || (domain.healthStatus !== "up" && domain.healthStatus !== "down"))
        return "not checked yet";
    return { value: domain.healthStatus === "up" ? 1 : 0, at: new Date(now) };
}

/** A certificate's expiry moves in days, so its host is asked once an hour. */
const CERT_KEEP_MS = 60 * 60_000;
const CERT_KEPT_HOSTS = 500;
const certificates = new Map<string, { readAt: number; validTo: Date }>();

async function domainCertReading(domainId: string, now: number): Promise<MetricReading> {
    const domain = await prisma.domain.findUnique({
        where: { id: domainId },
        select: { hostname: true }
    });
    if (!domain) return "subject not available";
    let kept = certificates.get(domain.hostname);
    if (!kept || now - kept.readAt >= CERT_KEEP_MS) {
        const { peerCertificate } = await import("@/lib/diagnostics/checks");
        const peer = await peerCertificate(domain.hostname).catch(() => null);
        if (!peer?.validTo) return "certificate unavailable";
        kept = { readAt: now, validTo: peer.validTo };
        if (certificates.size >= CERT_KEPT_HOSTS) certificates.clear();
        certificates.set(domain.hostname, kept);
    }
    return { value: Math.floor((kept.validTo.getTime() - now) / 86_400_000), at: new Date(now) };
}

type UpsColumn = "charge" | "runtimeS" | "load" | "inputV" | "outputV" | "batteryV" | "powerW";

/** A UPS's newest sample's column, in the unit it is typed in. */
async function upsReading(
    upsId: string,
    column: UpsColumn,
    scale: number,
    now: number
): Promise<MetricReading> {
    const sample = await prisma.upsSample.findFirst({
        where: { upsId },
        orderBy: { ts: "desc" },
        select: {
            ts: true,
            charge: true,
            runtimeS: true,
            load: true,
            inputV: true,
            outputV: true,
            batteryV: true,
            powerW: true
        }
    });
    if (!sample || now - sample.ts.getTime() >= RECENT_SAMPLE_MS) return "no recent metrics";
    const value = sample[column];
    return typeof value === "number"
        ? { value: value / scale, at: sample.ts }
        : "metric unavailable";
}

const UPS_READINGS: readonly { id: string; column: UpsColumn; unit: string; scale: number }[] = [
    { id: "ups.charge", column: "charge", unit: "%", scale: 1 },
    { id: "ups.runtime", column: "runtimeS", unit: "min", scale: 60 },
    { id: "ups.load", column: "load", unit: "%", scale: 1 },
    { id: "ups.input_voltage", column: "inputV", unit: "V", scale: 1 },
    { id: "ups.output_voltage", column: "outputV", unit: "V", scale: 1 },
    { id: "ups.battery_voltage", column: "batteryV", unit: "V", scale: 1 },
    { id: "ups.power", column: "powerW", unit: "W", scale: 1 }
];

// A UPS is an instance administrator's, as every UPS screen and route is.
registerThresholdKind({
    kind: "ups",
    subjects: async (actor, request) =>
        actor.isAdmin ? upsOptions(request) : { items: [], next: null },
    mayRead: async (actor, id) =>
        actor.isAdmin &&
        (await prisma.ups.findUnique({ where: { id }, select: { id: true } })) !== null,
    sources: UPS_READINGS.map((entry) => ({
        id: entry.id,
        unit: entry.unit,
        read: (id, now) => upsReading(id, entry.column, entry.scale, now)
    }))
});
