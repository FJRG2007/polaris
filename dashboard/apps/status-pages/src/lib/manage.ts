/**
 * The operator's side: pages, components, checks, incidents and maintenance.
 * Every function here is called by an action that has already required
 * `status.manage` and validated its input.
 *
 * Server-only.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { randomBytes } from "node:crypto";
import { host } from "@polaris/app-host";
import { StatusRefusal } from "./outcome";
import { trySyncStatusEdge } from "./edge";
import { SAFE_METHODS } from "../model/checks";
import type { CheckInput, PageInput } from "../model/schemas";
import { transition, type IncidentState } from "../model/incidents";

export interface PageSummary {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly published: boolean;
    readonly components: number;
    readonly openIncidents: number;
}

/** Every page, or only these ones - the pages shared with somebody who does
 *  not run status pages. */
export async function listPages(only?: readonly string[]): Promise<PageSummary[]> {
    if (only && only.length === 0) return [];
    const pages = await prisma.statusPage.findMany({
        where: only ? { id: { in: [...only] } } : undefined,
        orderBy: { createdAt: "asc" },
        take: 200,
        select: {
            id: true,
            slug: true,
            title: true,
            published: true,
            _count: { select: { components: true, incidents: { where: { resolvedAt: null } } } }
        }
    });
    return pages.map((page) => ({
        id: page.id,
        slug: page.slug,
        title: page.title,
        published: page.published,
        components: page._count.components,
        openIncidents: page._count.incidents
    }));
}

export interface CheckView {
    readonly id: string;
    readonly kind: string;
    readonly target: string;
    readonly port: number | null;
    readonly expectStatus: number | null;
    readonly keyword: string;
    readonly dnsType: string | null;
    readonly dnsExpect: string;
    readonly intervalSec: number;
    readonly timeoutMs: number;
    readonly enabled: boolean;
    readonly lastStatus: string | null;
    readonly lastLatencyMs: number | null;
    readonly lastError: string | null;
    readonly lastCheckedAt: string | null;
    readonly method: string;
    /** Empty for somebody who does not run status pages: they often hold a key. */
    readonly headers: string;
    readonly requestBody: string;
    readonly followRedirects: boolean;
    readonly keywordAbsent: boolean;
    readonly jsonPath: string;
    readonly jsonExpect: string;
    readonly maxLatencyMs: number | null;
    readonly certWarnDays: number | null;
    readonly certExpiresAt: string | null;
    readonly pushToken: string | null;
    readonly graceSec: number;
    readonly lastBeatAt: string | null;
    readonly failAfter: number;
    /** Sends more than a read, so only whoever runs status pages changes it. */
    readonly advanced: boolean;
}

export interface PageDetail {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly published: boolean;
    readonly customDomain: string | null;
    readonly components: readonly {
        readonly id: string;
        readonly name: string;
        readonly description: string;
        readonly checks: readonly CheckView[];
    }[];
    readonly incidents: readonly {
        readonly id: string;
        readonly title: string;
        readonly state: string;
        readonly impact: string;
        readonly componentIds: readonly string[];
        readonly startedAt: string;
        readonly resolvedAt: string | null;
        readonly updates: readonly {
            readonly id: string;
            readonly state: string;
            readonly body: string;
            readonly at: string;
        }[];
    }[];
    readonly maintenance: readonly {
        readonly id: string;
        readonly title: string;
        readonly body: string;
        readonly componentIds: readonly string[];
        readonly startsAt: string;
        readonly endsAt: string;
    }[];
}

export async function pageDetail(id: string, manager = false): Promise<PageDetail> {
    const page = await prisma.statusPage.findUnique({
        where: { id },
        select: {
            id: true,
            slug: true,
            title: true,
            description: true,
            published: true,
            customDomain: true,
            components: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                select: {
                    id: true,
                    name: true,
                    description: true,
                    checks: { orderBy: { createdAt: "asc" } }
                }
            },
            incidents: {
                orderBy: { startedAt: "desc" },
                take: 50,
                select: {
                    id: true,
                    title: true,
                    state: true,
                    impact: true,
                    componentIds: true,
                    startedAt: true,
                    resolvedAt: true,
                    updates: {
                        orderBy: { createdAt: "desc" },
                        take: 50,
                        select: { id: true, state: true, body: true, createdAt: true }
                    }
                }
            },
            maintenance: {
                orderBy: { startsAt: "desc" },
                take: 50,
                select: {
                    id: true,
                    title: true,
                    body: true,
                    componentIds: true,
                    startsAt: true,
                    endsAt: true
                }
            }
        }
    });
    if (!page) throw new StatusRefusal("errors.pageGone");
    return {
        ...page,
        components: page.components.map((component) => ({
            ...component,
            checks: component.checks.map((check) => ({
                id: check.id,
                kind: check.kind,
                target: check.target,
                port: check.port,
                expectStatus: check.expectStatus,
                keyword: check.keyword,
                dnsType: check.dnsType,
                dnsExpect: check.dnsExpect,
                intervalSec: check.intervalSec,
                timeoutMs: check.timeoutMs,
                enabled: check.enabled,
                lastStatus: check.lastStatus,
                lastLatencyMs: check.lastLatencyMs,
                lastError: check.lastError,
                lastCheckedAt: check.lastCheckedAt?.toISOString() ?? null,
                method: check.method,
                headers: manager ? check.headers : "",
                requestBody: manager ? check.requestBody : "",
                followRedirects: check.followRedirects,
                keywordAbsent: check.keywordAbsent,
                jsonPath: check.jsonPath,
                jsonExpect: check.jsonExpect,
                maxLatencyMs: check.maxLatencyMs,
                certWarnDays: check.certWarnDays,
                certExpiresAt: check.certExpiresAt?.toISOString() ?? null,
                pushToken: check.pushToken,
                graceSec: check.graceSec,
                lastBeatAt: check.lastBeatAt?.toISOString() ?? null,
                failAfter: check.failAfter,
                advanced: isAdvanced(check)
            }))
        })),
        incidents: page.incidents.map((incident) => ({
            ...incident,
            startedAt: incident.startedAt.toISOString(),
            resolvedAt: incident.resolvedAt?.toISOString() ?? null,
            updates: incident.updates.map((update) => ({
                id: update.id,
                state: update.state,
                body: update.body,
                at: update.createdAt.toISOString()
            }))
        })),
        maintenance: page.maintenance.map((window) => ({
            ...window,
            startsAt: window.startsAt.toISOString(),
            endsAt: window.endsAt.toISOString()
        }))
    };
}

function isUniqueViolation(caught: unknown): boolean {
    return (caught as { code?: string } | null)?.code === "P2002";
}

export async function savePage(
    id: string | null,
    input: PageInput,
    userId: string
): Promise<{ id: string }> {
    try {
        if (id) {
            await prisma.statusPage.update({ where: { id }, data: input });
            // Publishing, unpublishing or a new slug changes what its domain serves.
            await trySyncStatusEdge();
            return { id };
        }
        const page = await prisma.statusPage.create({
            data: { ...input, createdById: userId },
            select: { id: true }
        });
        return page;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new StatusRefusal("errors.slugTaken");
        throw caught;
    }
}

export async function deletePage(id: string): Promise<void> {
    await prisma.statusPage.deleteMany({ where: { id } });
    // Nobody keeps a page that no longer exists.
    await host.accessGrants.dropGrantsFor("status.page", id);
    await trySyncStatusEdge();
}

/** How a page's custom domain stands: the record it needs, and whether it
 *  already points here. */
export interface DomainStatus {
    readonly domain: string;
    /** `ready` - the name answers with this server's address.
     *  `created` - Polaris just wrote the record through the connected DNS account.
     *  `conflict` - a record exists and points elsewhere (`current`).
     *  `manual` - the operator adds the record; `ip` is what it must name, null
     *  when this server does not know its own public address. */
    readonly state: "ready" | "created" | "conflict" | "manual";
    readonly ip: string | null;
    readonly current: string | null;
    /** No address takes visitors while a backup tunnel holds the domain's records. */
    readonly noWayIn: boolean;
    /** Whether the edge file was written with this domain in it. */
    readonly routed: boolean;
}

/** Asks DNS (and the connected DNS account, when there is one) about a domain. */
export async function domainStatus(domain: string, routed: boolean): Promise<DomainStatus> {
    const result = await host.domainDns.provisionHostnameDns(domain);
    return {
        domain,
        state: result.status === "unchanged" ? "ready" : result.status,
        ip: result.ip,
        current: result.content ?? null,
        noWayIn: result.noWayIn === true,
        routed
    };
}

/** Sets or removes a page's custom domain and rewrites the edge. */
export async function setCustomDomain(
    id: string,
    domain: string | null
): Promise<DomainStatus | null> {
    if (domain) {
        const [taken, other] = await Promise.all([
            host.appEdge.edgeHostnameTaken(domain),
            prisma.statusPage.findFirst({
                where: { customDomain: domain, NOT: { id } },
                select: { id: true }
            })
        ]);
        if (taken || other) throw new StatusRefusal("errors.domainTaken");
    }
    try {
        await prisma.statusPage.update({ where: { id }, data: { customDomain: domain } });
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new StatusRefusal("errors.domainTaken");
        throw caught;
    }
    const routed = await trySyncStatusEdge();
    if (!domain) {
        if (!routed) throw new StatusRefusal("errors.edgeWrite");
        return null;
    }
    return domainStatus(domain, routed);
}

/** Checks a page's domain again, rewriting the edge on the way so a missed
 *  write repairs itself from here. */
export async function checkCustomDomain(id: string): Promise<DomainStatus | null> {
    const page = await prisma.statusPage.findUnique({
        where: { id },
        select: { customDomain: true }
    });
    if (!page) throw new StatusRefusal("errors.pageGone");
    if (!page.customDomain) return null;
    const routed = await trySyncStatusEdge();
    return domainStatus(page.customDomain, routed);
}

export async function addComponent(input: { pageId: string; name: string; description: string }) {
    const last = await prisma.statusComponent.findFirst({
        where: { pageId: input.pageId },
        orderBy: { position: "desc" },
        select: { position: true }
    });
    return prisma.statusComponent.create({
        data: { ...input, position: (last?.position ?? 0) + 1 },
        select: { id: true }
    });
}

export async function updateComponent(id: string, input: { name: string; description: string }) {
    await prisma.statusComponent.update({ where: { id }, data: input });
}

export async function deleteComponent(id: string) {
    await prisma.statusComponent.deleteMany({ where: { id } });
}

/** Whether a check sends more than a read: another method, headers or a body. */
export function isAdvanced(check: {
    method?: string;
    headers?: string;
    requestBody?: string;
}): boolean {
    return (
        !SAFE_METHODS.includes(check.method ?? "GET") ||
        Boolean(check.headers) ||
        Boolean(check.requestBody)
    );
}

/** The stored row for a check, every field the kind does not use cleared. */
export function checkRow(input: CheckInput) {
    const base = {
        kind: input.kind as string,
        target: "",
        intervalSec: input.intervalSec,
        timeoutMs: input.timeoutMs,
        enabled: input.enabled,
        failAfter: input.failAfter,
        port: null as number | null,
        expectStatus: null as number | null,
        keyword: "",
        keywordAbsent: false,
        jsonPath: "",
        jsonExpect: "",
        method: "GET" as string,
        headers: "",
        requestBody: "",
        followRedirects: false,
        maxLatencyMs: null as number | null,
        certWarnDays: null as number | null,
        dnsType: null as string | null,
        dnsExpect: "",
        graceSec: 60
    };
    switch (input.kind) {
        case "http":
            return {
                ...base,
                target: input.target as string,
                expectStatus: input.expectStatus,
                keyword: input.keyword,
                keywordAbsent: input.keywordAbsent,
                jsonPath: input.jsonPath,
                jsonExpect: input.jsonExpect,
                method: input.method,
                headers: input.headers,
                requestBody: ["GET", "HEAD"].includes(input.method) ? "" : input.requestBody,
                followRedirects: input.followRedirects,
                maxLatencyMs: input.maxLatencyMs,
                certWarnDays: input.certWarnDays
            };
        case "tcp":
        case "ping":
            return {
                ...base,
                target: input.target,
                port: input.port,
                maxLatencyMs: input.maxLatencyMs
            };
        case "icmp":
            return { ...base, target: input.target, maxLatencyMs: input.maxLatencyMs };
        case "tls":
            return {
                ...base,
                target: input.target,
                port: input.port,
                certWarnDays: input.certWarnDays
            };
        case "dns":
            return {
                ...base,
                target: input.target,
                dnsType: input.dnsType,
                dnsExpect: input.dnsExpect
            };
        case "push":
            return { ...base, graceSec: input.graceSec };
    }
}

/** The host a target names, for a service made from it. */
function targetName(target: string): string {
    try {
        return new URL(target).hostname;
    } catch {
        return target;
    }
}

/** The service a new monitor goes in: the one named, or the page's service of
 *  that name, made when there is none. */
async function componentFor(input: CheckInput): Promise<string> {
    if (input.componentId) return input.componentId;
    if (!input.pageId) throw new StatusRefusal("errors.checkInput");
    const name = input.componentName || targetName("target" in input ? String(input.target) : "");
    if (!name) throw new StatusRefusal("errors.checkInput");
    const existing = await prisma.statusComponent.findFirst({
        where: { pageId: input.pageId, name },
        select: { id: true }
    });
    if (existing) return existing.id;
    return (await addComponent({ pageId: input.pageId, name, description: "" })).id;
}

export async function saveCheck(id: string | null, input: CheckInput) {
    const row = checkRow(input);
    const now = new Date();
    const data = { ...row, componentId: await componentFor(input), nextRunAt: now, failStreak: 0 };
    const stored = id
        ? await prisma.statusCheck.findUnique({
              where: { id },
              select: { kind: true, target: true, enabled: true, pushToken: true }
          })
        : null;
    if (id && !stored) throw new StatusRefusal("errors.monitorGone");
    const pushToken =
        input.kind === "push" ? (stored?.pushToken ?? randomBytes(32).toString("base64url")) : null;
    // Another thing watched: what was known about the old one does not apply.
    const changed = !stored || stored.kind !== row.kind || stored.target !== row.target;
    const rearmed = changed || (row.enabled && !stored.enabled);
    const reset = {
        ...(rearmed ? { armedAt: now } : {}),
        ...(changed
            ? { certExpiresAt: null, certWarnedFor: null, lastStatus: null, lastError: null }
            : {}),
        // A paused monitor is nobody's outage.
        ...(changed || !row.enabled ? { alertedDownAt: null } : {})
    };
    if (id) {
        await prisma.statusCheck.update({ where: { id }, data: { ...data, ...reset, pushToken } });
        return { id };
    }
    return prisma.statusCheck.create({ data: { ...data, pushToken }, select: { id: true } });
}

/** Whether the stored check is one only a status manager may change. */
export async function storedAdvanced(id: string): Promise<boolean> {
    const stored = await prisma.statusCheck.findUnique({
        where: { id },
        select: { method: true, headers: true, requestBody: true }
    });
    return stored ? isAdvanced(stored) : false;
}

export async function deleteCheck(id: string) {
    await prisma.statusCheck.deleteMany({ where: { id } });
}
export async function openIncident(input: {
    pageId: string;
    title: string;
    impact: string;
    state: IncidentState;
    body: string;
    componentIds: string[];
}) {
    const now = new Date();
    return prisma.statusIncident.create({
        data: {
            pageId: input.pageId,
            title: input.title,
            impact: input.impact,
            state: input.state,
            componentIds: input.componentIds,
            startedAt: now,
            resolvedAt: input.state === "resolved" ? now : null,
            updates: { create: { state: input.state, body: input.body } }
        },
        select: { id: true }
    });
}

export async function postIncidentUpdate(input: {
    incidentId: string;
    state: IncidentState;
    body: string;
}) {
    const incident = await prisma.statusIncident.findUnique({
        where: { id: input.incidentId },
        select: { state: true, resolvedAt: true }
    });
    if (!incident) throw new StatusRefusal("errors.incidentGone");
    const next = transition(
        { state: incident.state as IncidentState, resolvedAt: incident.resolvedAt },
        input.state,
        new Date()
    );
    if (!next.ok) throw new StatusRefusal("errors.resolvedReopen");
    await prisma.statusIncident.update({
        where: { id: input.incidentId },
        data: {
            state: next.state,
            resolvedAt: next.resolvedAt,
            updates: { create: { state: input.state, body: input.body } }
        }
    });
}

export async function deleteIncident(id: string) {
    await prisma.statusIncident.deleteMany({ where: { id } });
}

export async function saveMaintenance(input: {
    pageId: string;
    title: string;
    body: string;
    componentIds: string[];
    startsAt: Date;
    endsAt: Date;
}) {
    return prisma.statusMaintenance.create({ data: input, select: { id: true } });
}

export async function deleteMaintenance(id: string) {
    await prisma.statusMaintenance.deleteMany({ where: { id } });
}

/** One deployed address as the check form's picker shows it: the id is the URL. */
export interface DeployedTarget {
    id: string;
    name: string;
}

/**
 * Polaris's own deployed addresses, for a check to point at without typing - a
 * page at a time, searched by hostname or app name in the database and continued
 * on the hostname (unique), so the form never holds every domain there is.
 */
export async function deployedTargets(request: {
    query: string;
    cursor: string | null;
    limit: number;
}): Promise<{ items: DeployedTarget[]; next: string | null }> {
    const domains = await prisma.domain.findMany({
        where: {
            enabled: true,
            NOT: { kind: "release" },
            ...(request.query
                ? {
                      OR: [
                          { hostname: { contains: request.query, mode: "insensitive" as const } },
                          {
                              application: {
                                  name: { contains: request.query, mode: "insensitive" as const }
                              }
                          }
                      ]
                  }
                : {}),
            ...(request.cursor ? { hostname: { gt: request.cursor } } : {})
        },
        orderBy: { hostname: "asc" },
        // One past the page: the extra row is how the end is known without counting.
        take: request.limit + 1,
        select: { hostname: true, https: true, application: { select: { name: true } } }
    });
    const page = domains.slice(0, request.limit);
    return {
        items: page.map((domain) => ({
            id: `${domain.https ? "https" : "http"}://${domain.hostname}/`,
            name: `${domain.application.name} (${domain.hostname})`
        })),
        next: domains.length > request.limit ? (page[page.length - 1]?.hostname ?? null) : null
    };
}
