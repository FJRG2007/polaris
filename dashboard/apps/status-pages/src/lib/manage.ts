/**
 * The operator's side: pages, components, checks, incidents and maintenance.
 * Every function here is called by an action that has already required
 * `status.manage` and validated its input.
 *
 * Server-only.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { emit } from "./webhooks";
import { announce } from "./notices";
import { hashPassword } from "./access";
import { randomBytes } from "node:crypto";
import type { BrandingInput, AccessMode } from "../model/access";
import { StatusRefusal } from "./outcome";
import { trySyncStatusEdge } from "./edge";
import { moved } from "../model/components";
import type {
    ComponentInput,
    GroupInput,
    MaintenanceInput,
    PageInput,
    TemplateInput
} from "../model/schemas";
import {
    readImpacts,
    transition,
    type ComponentImpact,
    type IncidentState
} from "../model/incidents";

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

/** A monitor as a page shows it: how it stands, never how it is set up. */
export interface CheckView {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly target: string;
    readonly port: number | null;
    readonly enabled: boolean;
    readonly lastStatus: string | null;
    readonly lastLatencyMs: number | null;
    readonly lastError: string | null;
    readonly lastCheckedAt: string | null;
}

const MONITOR_SELECT = {
    id: true,
    name: true,
    kind: true,
    target: true,
    port: true,
    enabled: true,
    lastStatus: true,
    lastLatencyMs: true,
    lastError: true,
    lastCheckedAt: true
} as const;

export interface PageDetail {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly published: boolean;
    readonly subscribersEnabled: boolean;
    readonly customDomain: string | null;
    readonly historyDays: number;
    readonly autoIncidents: boolean;
    readonly access: string;
    readonly hasPassword: boolean;
    /** A Slack app is connected; its secrets are never read back. */
    readonly slack: boolean;
    readonly analyticsKey: string;
    readonly allowList: readonly string[];
    readonly logo: string;
    readonly favicon: string;
    readonly accentColor: string;
    readonly theme: string;
    readonly locale: string;
    readonly timezone: string;
    readonly customCss: string;
    readonly headerText: string;
    readonly footerText: string;
    readonly remindHours: number;
    readonly templates: readonly {
        readonly id: string;
        readonly name: string;
        readonly title: string;
        readonly body: string;
        readonly impact: string;
    }[];
    readonly groups: readonly {
        readonly id: string;
        readonly name: string;
        readonly collapse: string;
    }[];
    readonly components: readonly {
        readonly id: string;
        readonly name: string;
        readonly description: string;
        readonly groupId: string | null;
        readonly statusOverride: string | null;
        readonly link: string;
        readonly tags: readonly string[];
        readonly hidden: boolean;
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
        readonly componentImpacts: Readonly<Record<string, ComponentImpact>>;
        readonly commander: string;
        readonly postmortem: string;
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
        readonly notify: boolean;
        readonly recurrence: string;
        readonly recurrenceUntil: string | null;
    }[];
}

export async function pageDetail(id: string): Promise<PageDetail> {
    const page = await prisma.statusPage.findUnique({
        where: { id },
        select: {
            id: true,
            slug: true,
            title: true,
            description: true,
            published: true,
            subscribersEnabled: true,
            customDomain: true,
            historyDays: true,
            autoIncidents: true,
            access: true,
            passwordHash: true,
            allowList: true,
            logo: true,
            favicon: true,
            accentColor: true,
            theme: true,
            locale: true,
            timezone: true,
            customCss: true,
            headerText: true,
            footerText: true,
            slackBotToken: true,
            analyticsKey: true,
            remindHours: true,
            templates: {
                orderBy: { createdAt: "asc" },
                take: 100,
                select: { id: true, name: true, title: true, body: true, impact: true }
            },
            groups: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                select: { id: true, name: true, collapse: true }
            },
            components: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                select: {
                    id: true,
                    name: true,
                    description: true,
                    groupId: true,
                    statusOverride: true,
                    link: true,
                    tags: true,
                    hidden: true,
                    monitors: {
                        orderBy: { createdAt: "asc" },
                        select: { check: { select: MONITOR_SELECT } }
                    }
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
                    componentImpacts: true,
                    commander: true,
                    postmortem: true,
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
                    endsAt: true,
                    notify: true,
                    recurrence: true,
                    recurrenceUntil: true
                }
            }
        }
    });
    if (!page) throw new StatusRefusal("errors.pageGone");
    const { passwordHash, slackBotToken, ...shown } = page;
    return {
        ...shown,
        // The hash never leaves the server.
        hasPassword: Boolean(passwordHash),
        slack: Boolean(slackBotToken),
        components: page.components.map(({ monitors, ...component }) => ({
            ...component,
            checks: monitors.map(({ check }) => ({
                ...check,
                lastCheckedAt: check.lastCheckedAt?.toISOString() ?? null
            }))
        })),
        incidents: page.incidents.map((incident) => ({
            ...incident,
            componentImpacts: readImpacts(incident.componentImpacts),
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
            endsAt: window.endsAt.toISOString(),
            recurrenceUntil: window.recurrenceUntil?.toISOString() ?? null
        }))
    };
}

function isUniqueViolation(caught: unknown): boolean {
    return (caught as { code?: string } | null)?.code === "P2002";
}

export async function savePage(
    id: string | null,
    fields: PageInput,
    userId: string,
    locale = "en-US"
): Promise<{ id: string }> {
    // What the page writes on its own is in the language of whoever set it up.
    const input = { ...fields, autoIncidentLocale: locale };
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

/** A group named on a component must be one of that page's. */
async function assertGroupOn(pageId: string, groupId: string | null | undefined): Promise<void> {
    if (!groupId) return;
    const group = await prisma.statusComponentGroup.findFirst({
        where: { id: groupId, pageId },
        select: { id: true }
    });
    if (!group) throw new StatusRefusal("errors.groupGone");
}

export async function addComponent(
    input: Pick<ComponentInput, "pageId" | "name" | "description"> & Partial<ComponentInput>
) {
    await assertGroupOn(input.pageId, input.groupId);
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

export async function updateComponent(id: string, input: ComponentInput) {
    // The page is matched, never written: a component cannot change pages.
    const { pageId, ...data } = input;
    await assertGroupOn(pageId, data.groupId);
    const changed = await prisma.statusComponent.updateMany({ where: { id, pageId }, data });
    if (changed.count === 0) throw new StatusRefusal("errors.pageGone");
}

export async function deleteComponent(id: string) {
    await prisma.statusComponent.deleteMany({ where: { id } });
}

/** Moves a component one step among those of its own group. */
export async function moveComponent(id: string, direction: "up" | "down"): Promise<void> {
    const component = await prisma.statusComponent.findUnique({
        where: { id },
        select: { pageId: true, groupId: true }
    });
    if (!component) throw new StatusRefusal("errors.pageGone");
    const siblings = await prisma.statusComponent.findMany({
        where: { pageId: component.pageId, groupId: component.groupId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true }
    });
    const order = moved(
        siblings.map((row) => row.id),
        id,
        direction
    );
    if (!order) return;
    await prisma.$transaction(
        order.map((row, index) =>
            prisma.statusComponent.update({ where: { id: row }, data: { position: index + 1 } })
        )
    );
}

export async function saveGroup(id: string | null, input: GroupInput): Promise<{ id: string }> {
    const { pageId, ...data } = input;
    if (id) {
        const changed = await prisma.statusComponentGroup.updateMany({
            where: { id, pageId },
            data
        });
        if (changed.count === 0) throw new StatusRefusal("errors.groupGone");
        return { id };
    }
    const last = await prisma.statusComponentGroup.findFirst({
        where: { pageId },
        orderBy: { position: "desc" },
        select: { position: true }
    });
    return prisma.statusComponentGroup.create({
        data: { ...input, position: (last?.position ?? 0) + 1 },
        select: { id: true }
    });
}

/** Removes a group; its components stay on the page, outside any group. */
export async function deleteGroup(id: string): Promise<void> {
    await prisma.statusComponentGroup.deleteMany({ where: { id } });
}

export async function moveGroup(id: string, direction: "up" | "down"): Promise<void> {
    const group = await prisma.statusComponentGroup.findUnique({
        where: { id },
        select: { pageId: true }
    });
    if (!group) throw new StatusRefusal("errors.groupGone");
    const siblings = await prisma.statusComponentGroup.findMany({
        where: { pageId: group.pageId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true }
    });
    const order = moved(
        siblings.map((row) => row.id),
        id,
        direction
    );
    if (!order) return;
    await prisma.$transaction(
        order.map((row, index) =>
            prisma.statusComponentGroup.update({
                where: { id: row },
                data: { position: index + 1 }
            })
        )
    );
}

/**
 * The monitors somebody may put on a page, a page at a time: every one for
 * whoever runs status pages (`pages` null), otherwise those already on a page
 * they edit, so attaching never hands them a monitor they could not see.
 */
export async function attachableMonitors(
    pages: readonly string[] | null,
    request: { query: string; cursor: string | null; limit: number }
): Promise<{ items: { id: string; name: string }[]; next: string | null }> {
    const rows = await prisma.statusCheck.findMany({
        where: {
            AND: [
                pages ? { links: { some: { component: { pageId: { in: [...pages] } } } } } : {},
                request.query
                    ? {
                          OR: [
                              { name: { contains: request.query, mode: "insensitive" as const } },
                              { target: { contains: request.query, mode: "insensitive" as const } }
                          ]
                      }
                    : {}
            ]
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...(request.cursor ? { cursor: { id: request.cursor }, skip: 1 } : {}),
        take: request.limit + 1,
        select: { id: true, name: true, target: true }
    });
    const page = rows.slice(0, request.limit);
    return {
        items: page.map((row) => ({
            id: row.id,
            name: row.name && row.target ? `${row.name} (${row.target})` : row.name || row.target
        })),
        next: rows.length > request.limit ? (page[page.length - 1]?.id ?? null) : null
    };
}

/** Whether a monitor is one the caller may put on a page (`pages` null: any). */
export async function monitorWithin(
    pages: readonly string[] | null,
    checkId: string
): Promise<boolean> {
    const found = await prisma.statusCheck.findFirst({
        where: {
            id: checkId,
            ...(pages ? { links: { some: { component: { pageId: { in: [...pages] } } } } } : {})
        },
        select: { id: true }
    });
    return found !== null;
}

/** Shows a monitor on a service: the one named, or one named after the monitor,
 *  made when the page has none of that name. */
export async function attachMonitor(input: {
    pageId: string;
    componentId: string | null;
    checkId: string;
}): Promise<void> {
    const monitor = await prisma.statusCheck.findUnique({
        where: { id: input.checkId },
        select: { name: true, target: true }
    });
    if (!monitor) throw new StatusRefusal("errors.monitorGone");
    let componentId = input.componentId;
    if (componentId) {
        const service = await prisma.statusComponent.findFirst({
            where: { id: componentId, pageId: input.pageId },
            select: { id: true }
        });
        if (!service) throw new StatusRefusal("errors.pageGone");
    } else {
        const name = (monitor.name || monitor.target).slice(0, 80);
        if (!name) throw new StatusRefusal("errors.monitorGone");
        const existing = await prisma.statusComponent.findFirst({
            where: { pageId: input.pageId, name },
            select: { id: true }
        });
        componentId =
            existing?.id ??
            (await addComponent({ pageId: input.pageId, name, description: "" })).id;
    }
    await prisma.statusMonitorLink.upsert({
        where: { componentId_checkId: { componentId, checkId: input.checkId } },
        create: { componentId, checkId: input.checkId },
        update: {}
    });
}

/** Takes a monitor off a service. The monitor keeps running in Watch. */
export async function detachMonitor(componentId: string, checkId: string): Promise<void> {
    await prisma.statusMonitorLink.deleteMany({ where: { componentId, checkId } });
}

export async function openIncident(input: {
    pageId: string;
    title: string;
    impact: string;
    state: IncidentState;
    body: string;
    componentIds: string[];
    componentImpacts?: Record<string, ComponentImpact>;
    startedAt?: Date | null;
    resolvedAt?: Date | null;
    notify: boolean;
}) {
    const now = new Date();
    const startedAt = input.startedAt ?? now;
    const incident = await prisma.statusIncident.create({
        data: {
            pageId: input.pageId,
            title: input.title,
            impact: input.impact,
            state: input.state,
            componentIds: input.componentIds,
            componentImpacts: onlyListed(input.componentImpacts, input.componentIds),
            startedAt,
            resolvedAt: input.state === "resolved" ? (input.resolvedAt ?? now) : null,
            updates: {
                create: { state: input.state, body: input.body, createdAt: startedAt }
            }
        },
        select: { id: true }
    });
    await emit(input.pageId, "incident.created", {
        id: incident.id,
        title: input.title,
        state: input.state,
        impact: input.impact,
        body: input.body,
        componentIds: input.componentIds
    });
    if (input.notify) {
        await announce({
            pageId: input.pageId,
            kind: "incident",
            state: input.state,
            title: input.title,
            body: input.body,
            componentIds: input.componentIds
        });
    }
    return incident;
}

export async function postIncidentUpdate(input: {
    incidentId: string;
    state: IncidentState;
    body: string;
    notify: boolean;
}) {
    const incident = await prisma.statusIncident.findUnique({
        where: { id: input.incidentId },
        select: {
            state: true,
            resolvedAt: true,
            pageId: true,
            title: true,
            componentIds: true
        }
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
    await emit(
        incident.pageId,
        input.state === "resolved" ? "incident.resolved" : "incident.updated",
        { id: input.incidentId, title: incident.title, state: input.state, body: input.body }
    );
    if (input.notify) {
        await announce({
            pageId: incident.pageId,
            kind: "incident",
            state: input.state,
            title: incident.title,
            body: input.body,
            componentIds: incident.componentIds
        });
    }
}

export async function deleteIncident(id: string) {
    await prisma.statusIncident.deleteMany({ where: { id } });
}

/** Changes what an incident says about itself, including when it happened. */
export async function editIncident(input: {
    id: string;
    title: string;
    impact: string;
    componentIds: string[];
    componentImpacts: Record<string, ComponentImpact>;
    startedAt: Date;
    resolvedAt: Date | null;
    commander: string;
    postmortem: string;
}): Promise<void> {
    const incident = await prisma.statusIncident.findUnique({
        where: { id: input.id },
        select: { resolvedAt: true }
    });
    if (!incident) throw new StatusRefusal("errors.incidentGone");
    const { id, componentImpacts, resolvedAt, ...data } = input;
    await prisma.statusIncident.update({
        where: { id },
        data: {
            ...data,
            componentImpacts: onlyListed(componentImpacts, input.componentIds),
            // Editing never opens or closes it; that is what an update does.
            resolvedAt: incident.resolvedAt ? (resolvedAt ?? incident.resolvedAt) : null
        }
    });
}

export async function editIncidentUpdate(id: string, body: string): Promise<void> {
    const changed = await prisma.statusIncidentUpdate.updateMany({ where: { id }, data: { body } });
    if (changed.count === 0) throw new StatusRefusal("errors.incidentGone");
}

export async function saveTemplate(
    id: string | null,
    input: TemplateInput
): Promise<{ id: string }> {
    const { pageId, ...data } = input;
    if (id) {
        const changed = await prisma.statusTemplate.updateMany({ where: { id, pageId }, data });
        if (changed.count === 0) throw new StatusRefusal("errors.pageGone");
        return { id };
    }
    return prisma.statusTemplate.create({ data: input, select: { id: true } });
}

export async function deleteTemplate(id: string): Promise<void> {
    await prisma.statusTemplate.deleteMany({ where: { id } });
}

export async function saveMaintenance(input: MaintenanceInput, id: string | null = null) {
    const data = {
        ...input,
        recurrenceAnchor: input.recurrence ? input.startsAt : null,
        recurrenceUntil: input.recurrence ? input.recurrenceUntil : null
    };
    let saved: { id: string };
    if (id) {
        const before = await prisma.statusMaintenance.findFirst({
            where: { id, pageId: input.pageId },
            select: { startsAt: true, endsAt: true }
        });
        if (!before) throw new StatusRefusal("errors.pageGone");
        const now = new Date();
        const moved =
            before.startsAt.getTime() !== input.startsAt.getTime() ||
            before.endsAt.getTime() !== input.endsAt.getTime();
        await prisma.statusMaintenance.update({
            where: { id },
            data: {
                ...data,
                // A new time still ahead is announced when it comes.
                ...(input.startsAt > now ? { startNotifiedAt: null } : {}),
                ...(input.endsAt > now ? { endNotifiedAt: null } : {})
            }
        });
        if (!moved) return { id };
        saved = { id };
    } else {
        saved = await prisma.statusMaintenance.create({ data, select: { id: true } });
    }
    await emit(input.pageId, id ? "maintenance.updated" : "maintenance.scheduled", {
        id: saved.id,
        title: input.title,
        startsAt: input.startsAt.toISOString(),
        endsAt: input.endsAt.toISOString(),
        componentIds: input.componentIds
    });
    if (input.notify) {
        await announce({
            pageId: input.pageId,
            kind: "maintenance",
            state: "scheduled",
            title: input.title,
            body: `${input.startsAt.toISOString()} - ${input.endsAt.toISOString()}\n${input.body}`.trim(),
            componentIds: input.componentIds
        });
    }
    return saved;
}

export async function postMaintenanceUpdate(id: string, body: string, notify: boolean) {
    const window = await prisma.statusMaintenance.findUnique({
        where: { id },
        select: { pageId: true, title: true, componentIds: true, startsAt: true }
    });
    if (!window) throw new StatusRefusal("errors.pageGone");
    await prisma.statusMaintenanceUpdate.create({ data: { maintenanceId: id, body } });
    await emit(window.pageId, "maintenance.updated", { id, title: window.title, body });
    if (notify) {
        await announce({
            pageId: window.pageId,
            kind: "maintenance",
            state: window.startsAt > new Date() ? "scheduled" : "started",
            title: window.title,
            body,
            componentIds: window.componentIds
        });
    }
}

export async function deleteMaintenance(id: string) {
    await prisma.statusMaintenance.deleteMany({ where: { id } });
}

/** Impacts kept only for the components the incident names. */
function onlyListed(
    impacts: Record<string, ComponentImpact> | undefined,
    componentIds: readonly string[]
): Record<string, ComponentImpact> {
    return Object.fromEntries(
        Object.entries(impacts ?? {}).filter(([id]) => componentIds.includes(id))
    );
}

export async function saveBranding(input: BrandingInput): Promise<void> {
    const { id, ...data } = input;
    await prisma.statusPage.update({ where: { id }, data });
}

/** Sets who may read a page. Every pass handed out before stops working. */
export async function saveAccess(input: {
    id: string;
    access: AccessMode;
    password: string;
    allowList: string[];
}): Promise<void> {
    const page = await prisma.statusPage.findUnique({
        where: { id: input.id },
        select: { access: true, passwordHash: true, accessSince: true }
    });
    if (!page) throw new StatusRefusal("errors.pageGone");
    const passwordHash = input.password ? hashPassword(input.password) : page.passwordHash;
    if (input.access === "password" && !passwordHash) {
        throw new StatusRefusal("errors.passwordNeeded");
    }
    await prisma.statusPage.update({
        where: { id: input.id },
        data: {
            access: input.access,
            passwordHash,
            allowList: input.allowList,
            accessSecret: randomBytes(32).toString("base64url"),
            accessSince: input.access === "public" ? null : (page.accessSince ?? new Date())
        }
    });
}
