"use server";

/**
 * Everything the status pages screen asks the server. Each action validates its
 * input before any work, and requires `status.manage` (inside `outcome`) or -
 * for what happens on one page - that page shared with the caller to edit
 * (inside `pageOutcome`, `lib/page-access`).
 */

import * as integrations from "../lib/integrations";
import { parsePageImport } from "../model/page-import";
import { importPage } from "../lib/page-import";
import { normalizeLabels, parseSubscriberImport } from "../model/subscriber-import";
import { z } from "zod";
import * as manage from "../lib/manage";
import { StatusRefusal, invalid, outcome, settle, type Outcome } from "../lib/outcome";
import { host } from "@polaris/app-host";
import { editablePageIds, isStatusManager, pageOutcome } from "../lib/page-access";
import { publicStatusPage, type PublicStatusPage } from "../lib/public";
import * as subscriptions from "../lib/subscriptions";
import { normalizeDestination, PUBLIC_CHANNELS } from "../model/subscriptions";
import {
    componentInput,
    customDomainInput,
    groupInput,
    moveInput,
    idInput,
    incidentEditInput,
    incidentInput,
    noteInput,
    templateInput,
    incidentUpdateInput,
    maintenanceInput,
    pageInput
} from "../model/schemas";
import { accessInput, brandingInput } from "../model/access";
import * as hooks from "../lib/webhooks";
import { webhookInput } from "../model/hooks";
import * as metrics from "../lib/metrics";
import { metricInput } from "../model/metrics";

const optionalId = z.object({ id: z.string().uuid().nullable() });

export async function listPagesAction(): Promise<
    Outcome<{ pages: manage.PageSummary[]; manager: boolean }>
> {
    let manager = false;
    return settle(
        async () => {
            const user = await host.session.requireUser();
            manager = await isStatusManager(user);
            return user;
        },
        async (userId) =>
            manager
                ? { pages: await manage.listPages(), manager }
                : { pages: await manage.listPages(await editablePageIds(userId)), manager }
    );
}

export async function pageDetailAction(
    input: unknown
): Promise<Outcome<{ page: manage.PageDetail }>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.id }], async () => {
        return { page: await manage.pageDetail(parsed.data.id) };
    });
}

export async function previewAction(
    input: unknown
): Promise<Outcome<{ view: PublicStatusPage | null }>> {
    const parsed = z.object({ slug: z.string().max(60) }).safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ slug: parsed.data.slug }], async () => ({
        view: await publicStatusPage(parsed.data.slug, new Date(), { includeUnpublished: true })
    }));
}

export async function savePageAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const page = pageInput.safeParse(input);
    if (!id.success || !page.success) return invalid();
    // A new page is made by whoever runs status pages; an existing one is
    // also kept by the people it was shared with.
    const pageId = id.data.id;
    const locale = await host.i18nRequest.getLocale();
    if (!pageId) return outcome((userId) => manage.savePage(null, page.data, userId, locale));
    return pageOutcome([{ page: pageId }], (userId) =>
        manage.savePage(pageId, page.data, userId, locale)
    );
}

export async function deletePageAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await manage.deletePage(parsed.data.id);
        return {};
    });
}

export async function saveComponentAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const component = componentInput.safeParse(input);
    if (!id.success || !component.success) return invalid();
    const targets = [
        { page: component.data.pageId },
        ...(id.data.id ? [{ components: [id.data.id] }] : [])
    ];
    return pageOutcome(targets, async () => {
        if (id.data.id) {
            await manage.updateComponent(id.data.id, component.data);
            return { id: id.data.id };
        }
        return manage.addComponent(component.data);
    });
}

export async function deleteComponentAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ components: [parsed.data.id] }], async () => {
        await manage.deleteComponent(parsed.data.id);
        return {};
    });
}

export async function moveComponentAction(input: unknown): Promise<Outcome<object>> {
    const parsed = moveInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ components: [parsed.data.id] }], async () => {
        await manage.moveComponent(parsed.data.id, parsed.data.direction);
        return {};
    });
}

export async function saveGroupAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const group = groupInput.safeParse(input);
    if (!id.success || !group.success) return invalid();
    const groupId = id.data.id;
    const targets = [{ page: group.data.pageId }, ...(groupId ? [{ group: groupId }] : [])];
    return pageOutcome(targets, () => manage.saveGroup(groupId, group.data));
}

export async function deleteGroupAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ group: parsed.data.id }], async () => {
        await manage.deleteGroup(parsed.data.id);
        return {};
    });
}

export async function moveGroupAction(input: unknown): Promise<Outcome<object>> {
    const parsed = moveInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ group: parsed.data.id }], async () => {
        await manage.moveGroup(parsed.data.id, parsed.data.direction);
        return {};
    });
}

const attachInput = z.object({
    pageId: z.string().uuid(),
    componentId: z.string().uuid().nullable(),
    checkId: z.string().uuid()
});

/** The pages the caller's monitor picker is held to; null is every monitor. */
async function monitorScope(): Promise<string[] | null> {
    const user = await host.session.requireUser();
    return (await isStatusManager(user)) ? null : editablePageIds(user.id);
}

export async function attachMonitorAction(input: unknown): Promise<Outcome<object>> {
    const parsed = attachInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { pageId, componentId, checkId } = parsed.data;
    const targets = [{ page: pageId }, ...(componentId ? [{ components: [componentId] }] : [])];
    return pageOutcome(targets, async () => {
        if (!(await manage.monitorWithin(await monitorScope(), checkId))) {
            throw new StatusRefusal("errors.notAllowed");
        }
        await manage.attachMonitor(parsed.data);
        return {};
    });
}

export async function detachMonitorAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z
        .object({ componentId: z.string().uuid(), checkId: z.string().uuid() })
        .safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ components: [parsed.data.componentId] }], async () => {
        await manage.detachMonitor(parsed.data.componentId, parsed.data.checkId);
        return {};
    });
}

const pickerInput = z
    .object({
        query: z.string().trim().max(120).default(""),
        cursor: z.string().uuid().nullable().default(null),
        limit: z.number().int().min(1).max(50).default(50)
    })
    .strict();

/** A page of the monitors the caller may show, in the shape a paged picker reads. */
export async function monitorOptionsAction(
    input: unknown
): Promise<{ items: { id: string; name: string }[]; next: string | null } | { error: string }> {
    const parsed = pickerInput.safeParse(input ?? {});
    if (!parsed.success) return { error: "invalid" };
    const answer = await settle(
        () => host.session.requireUser(),
        async () => manage.attachableMonitors(await monitorScope(), parsed.data)
    );
    return answer.ok ? { items: answer.items, next: answer.next } : { error: answer.error };
}

export async function openIncidentAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const parsed = incidentInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome(
        [{ page: parsed.data.pageId }, { components: parsed.data.componentIds }],
        () => manage.openIncident(parsed.data)
    );
}

export async function postIncidentUpdateAction(input: unknown): Promise<Outcome<object>> {
    const parsed = incidentUpdateInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ incident: parsed.data.incidentId }], async () => {
        await manage.postIncidentUpdate(parsed.data);
        return {};
    });
}

export async function deleteIncidentAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ incident: parsed.data.id }], async () => {
        await manage.deleteIncident(parsed.data.id);
        return {};
    });
}

export async function saveMaintenanceAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const parsed = maintenanceInput.safeParse(input);
    if (!parsed.success) return invalid();
    const windowId = id.success ? id.data.id : null;
    return pageOutcome(
        [
            { page: parsed.data.pageId },
            { components: parsed.data.componentIds },
            ...(windowId ? [{ maintenance: windowId }] : [])
        ],
        () => manage.saveMaintenance(parsed.data, windowId)
    );
}

export async function postMaintenanceUpdateAction(input: unknown): Promise<Outcome<object>> {
    const parsed = noteInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { id, body, notify } = parsed.data;
    return pageOutcome([{ maintenance: id }], async () => {
        await manage.postMaintenanceUpdate(id, body, notify);
        return {};
    });
}

export async function editIncidentAction(input: unknown): Promise<Outcome<object>> {
    const parsed = incidentEditInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome(
        [{ incident: parsed.data.id }, { components: parsed.data.componentIds }],
        async () => {
            await manage.editIncident(parsed.data);
            return {};
        }
    );
}

export async function editIncidentUpdateAction(input: unknown): Promise<Outcome<object>> {
    const parsed = noteInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ update: parsed.data.id }], async () => {
        await manage.editIncidentUpdate(parsed.data.id, parsed.data.body);
        return {};
    });
}

export async function saveTemplateAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const template = templateInput.safeParse(input);
    if (!template.success) return invalid();
    const templateId = id.success ? id.data.id : null;
    return pageOutcome(
        [{ page: template.data.pageId }, ...(templateId ? [{ template: templateId }] : [])],
        () => manage.saveTemplate(templateId, template.data)
    );
}

export async function deleteTemplateAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ template: parsed.data.id }], async () => {
        await manage.deleteTemplate(parsed.data.id);
        return {};
    });
}

export async function deleteMaintenanceAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ maintenance: parsed.data.id }], async () => {
        await manage.deleteMaintenance(parsed.data.id);
        return {};
    });
}

// Both are the manager's: a page's look runs on this origin, and its door
// decides who reads it.
export async function saveBrandingAction(input: unknown): Promise<Outcome<object>> {
    const parsed = brandingInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await manage.saveBranding(parsed.data);
        return {};
    });
}

export async function saveAccessAction(input: unknown): Promise<Outcome<object>> {
    const parsed = accessInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await manage.saveAccess(parsed.data);
        return {};
    });
}

// A webhook reaches addresses on this network, so only the manager sets one.
export async function listWebhooksAction(
    input: unknown
): Promise<Outcome<{ items: hooks.WebhookRow[] }>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ items: await hooks.listWebhooks(parsed.data.id) }));
}

export async function addWebhookAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const parsed = webhookInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(() => hooks.addWebhook(parsed.data));
}

export async function removeWebhookAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z.object({ pageId: z.string().uuid(), id: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await hooks.removeWebhook(parsed.data.pageId, parsed.data.id);
        return {};
    });
}

export async function listMetricsAction(
    input: unknown
): Promise<Outcome<{ items: metrics.MetricRow[] }>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.id }], async () => ({
        items: await metrics.listMetrics(parsed.data.id)
    }));
}

export async function saveMetricAction(input: unknown): Promise<Outcome<{ id: string }>> {
    const id = optionalId.safeParse(input);
    const metric = metricInput.safeParse(input);
    if (!metric.success) return invalid();
    // The page is matched on write, so a metric of another page is not touched.
    return pageOutcome([{ page: metric.data.pageId }], () =>
        metrics.saveMetric(id.success ? id.data.id : null, metric.data)
    );
}

export async function deleteMetricAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z.object({ pageId: z.string().uuid(), id: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        await metrics.deleteMetric(parsed.data.pageId, parsed.data.id);
        return {};
    });
}

export async function setCustomDomainAction(
    input: unknown
): Promise<Outcome<{ status: manage.DomainStatus | null }>> {
    const parsed = customDomainInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({
        status: await manage.setCustomDomain(parsed.data.id, parsed.data.domain)
    }));
}

export async function checkCustomDomainAction(
    input: unknown
): Promise<Outcome<{ status: manage.DomainStatus | null }>> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ status: await manage.checkCustomDomain(parsed.data.id) }));
}

const subscriberPage = z.object({
    pageId: z.string().uuid(),
    cursor: z.string().uuid().nullable().default(null),
    label: z.string().max(30).default("")
});

export async function listSubscribersAction(
    input: unknown
): Promise<Outcome<{ items: subscriptions.SubscriberRow[]; next: string | null; total: number }>> {
    const parsed = subscriberPage.safeParse(input);
    if (!parsed.success) return invalid();
    const { pageId, cursor, label } = parsed.data;
    return pageOutcome([{ page: pageId }], () =>
        subscriptions.listSubscribers(pageId, cursor, normalizeLabels(label)[0] ?? "")
    );
}

const subscriberInput = z.object({
    pageId: z.string().uuid(),
    channel: z.enum(PUBLIC_CHANNELS),
    destination: z.string().max(2000)
});

export async function addSubscriberAction(input: unknown): Promise<Outcome<object>> {
    const parsed = subscriberInput.safeParse(input);
    if (!parsed.success) return invalid();
    const destination = normalizeDestination(parsed.data.channel, parsed.data.destination);
    if (!destination) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        await subscriptions.addSubscriber(
            { ...parsed.data, destination },
            await host.i18nRequest.getLocale()
        );
        return {};
    });
}

const importInput = z.object({ pageId: z.string().uuid(), text: z.string().max(200_000) });

export async function importSubscribersAction(
    input: unknown
): Promise<Outcome<{ added: number; refused: number[] }>> {
    const parsed = importInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { rows, refused } = parseSubscriberImport(parsed.data.text);
    if (rows.length === 0) return invalid();
    const { pageId } = parsed.data;
    return pageOutcome([{ page: pageId }], async () => ({
        added: await subscriptions.importSubscribers(
            pageId,
            rows,
            await host.i18nRequest.getLocale()
        ),
        refused: refused.slice(0, 20)
    }));
}

const labelInput = z.object({
    pageId: z.string().uuid(),
    id: z.string().uuid(),
    labels: z.string().max(400)
});

export async function labelSubscriberAction(input: unknown): Promise<Outcome<object>> {
    const parsed = labelInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { pageId, id, labels } = parsed.data;
    return pageOutcome([{ page: pageId }], async () => {
        await subscriptions.labelSubscriber(pageId, id, normalizeLabels(labels));
        return {};
    });
}

const pageImport = z.object({ pageId: z.string().uuid(), text: z.string().max(900_000) });

export async function importPageAction(
    input: unknown
): Promise<Outcome<{ components: number; incidents: number }>> {
    const parsed = pageImport.safeParse(input);
    if (!parsed.success) return invalid();
    const found = parsePageImport(parsed.data.text);
    if (!found) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], () =>
        importPage(parsed.data.pageId, found)
    );
}

const slackInput = z
    .object({
        pageId: z.string().uuid(),
        signingSecret: z.string().trim().max(200),
        botToken: z.string().trim().max(300)
    })
    // Both, or neither to disconnect.
    .refine((value) =>
        value.signingSecret || value.botToken
            ? /^[a-f0-9]{16,128}$/i.test(value.signingSecret) && value.botToken.startsWith("xoxb-")
            : true
    );

export async function saveSlackAction(input: unknown): Promise<Outcome<object>> {
    const parsed = slackInput.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await integrations.saveSlack(parsed.data.pageId, parsed.data);
        return {};
    });
}

export async function analyticsSitesAction(): Promise<
    Outcome<{ sites: { key: string; name: string }[] }>
> {
    // Every project's name and key: an administrator's to see.
    const user = await host.session.requireUser();
    if (!user.isAdmin) return { ok: true, sites: [] };
    return outcome(async () => ({ sites: await integrations.analyticsSites() }));
}

export async function saveAnalyticsAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z
        .object({ pageId: z.string().uuid(), key: z.string().max(100) })
        .safeParse(input);
    if (!parsed.success) return invalid();
    const user = await host.session.requireUser();
    if (!user.isAdmin) return invalid();
    const { pageId, key } = parsed.data;
    return outcome(async () => {
        const known = await integrations.analyticsSites();
        if (key && !known.some((site) => site.key === key)) {
            throw new StatusRefusal("errors.checkInput");
        }
        await integrations.saveAnalytics(pageId, key);
        return {};
    });
}

export async function removeSubscriberAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z.object({ pageId: z.string().uuid(), id: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return invalid();
    return pageOutcome([{ page: parsed.data.pageId }], async () => {
        await subscriptions.removeSubscriber(parsed.data.pageId, parsed.data.id);
        return {};
    });
}
