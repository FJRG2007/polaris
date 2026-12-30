/**
 * The MCP tools Status pages' manifest declares (`polaris.catalog.mcpTools`).
 * The host has already checked the caller holds `status.manage` and the input
 * matches the declared fields; this file holds the words to the schemas the
 * screens use and does the work through the same functions.
 *
 * Server-only.
 */

import * as manage from "./manage";
import { statusT } from "./i18n";
import { prisma } from "@polaris/db";
import { publicStatusPage } from "./public";
import { StatusRefusal } from "./outcome";
import type { AppHostTypes } from "@polaris/app-host";
import {
    componentInput,
    incidentInput,
    incidentUpdateInput,
    maintenanceInput
} from "../model/schemas";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];

const MAX_ITEMS = 200;

const word = (value: unknown) => (typeof value === "string" ? value : "");
/** Component ids typed as one comma-separated string. */
const ids = (value: unknown) =>
    word(value)
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);

/** Turns a refusal into one the model reads; anything else is thrown on. */
function tool(work: AppMcpToolHandler): AppMcpToolHandler {
    return async (input, context) => {
        try {
            return await work(input, context);
        } catch (caught) {
            if (!(caught instanceof StatusRefusal)) throw caught;
            return { refused: (await statusT())(caught.key) };
        }
    };
}

const invalid = async () => ({ refused: (await statusT())("errors.checkInput") });

/** Refuses a component that is not on this page. */
async function onPage(pageId: string, componentIds: readonly string[]): Promise<boolean> {
    if (componentIds.length === 0) return true;
    const found = await prisma.statusComponent.count({
        where: { pageId, id: { in: [...componentIds] } }
    });
    return found === new Set(componentIds).size;
}

const list = tool(async () => {
    const pages = await manage.listPages();
    const items = pages.slice(0, MAX_ITEMS).map((page) => ({
        pageId: page.id,
        slug: page.slug,
        title: page.title,
        published: page.published,
        openIncidents: page.openIncidents
    }));
    return { output: { count: items.length, items } };
});

const get = tool(async (input) => {
    const page = await prisma.statusPage.findUnique({
        where: { id: word(input.pageId) },
        select: {
            slug: true,
            incidents: {
                where: { resolvedAt: null },
                take: 50,
                select: { id: true, title: true, state: true }
            }
        }
    });
    const view = page
        ? await publicStatusPage(page.slug, new Date(), { includeUnpublished: true })
        : null;
    if (!page || !view) throw new StatusRefusal("errors.pageGone");
    const items = [
        ...view.components.map((entry) => ({
            kind: "component",
            id: entry.id,
            name: entry.name,
            state: entry.state
        })),
        ...page.incidents.map((entry) => ({
            kind: "incident",
            id: entry.id,
            name: entry.title,
            state: entry.state
        }))
    ].slice(0, MAX_ITEMS);
    return { output: { count: items.length, items } };
});

const openIncident = tool(async (input) => {
    const parsed = incidentInput.safeParse({
        pageId: input.pageId,
        title: input.title,
        impact: input.impact,
        body: input.message,
        componentIds: ids(input.componentIds),
        notify: input.notify === true
    });
    if (!parsed.success || !(await onPage(parsed.data.pageId, parsed.data.componentIds))) {
        return invalid();
    }
    const incident = await manage.openIncident(parsed.data);
    return { output: { incidentId: incident.id } };
});

const postUpdate = tool(async (input) => {
    const parsed = incidentUpdateInput.safeParse({
        incidentId: input.incidentId,
        state: input.state,
        body: input.message,
        notify: input.notify === true
    });
    if (!parsed.success) return invalid();
    await manage.postIncidentUpdate(parsed.data);
    return { output: { incidentId: parsed.data.incidentId, state: parsed.data.state } };
});

const setStatus = tool(async (input) => {
    const row = await prisma.statusComponent.findUnique({
        where: { id: word(input.componentId) },
        select: {
            id: true,
            pageId: true,
            name: true,
            description: true,
            groupId: true,
            link: true,
            tags: true,
            hidden: true
        }
    });
    if (!row) return invalid();
    const { id, ...rest } = row;
    const parsed = componentInput.safeParse({
        ...rest,
        statusOverride: input.status === "automatic" ? null : input.status
    });
    if (!parsed.success) return invalid();
    await manage.updateComponent(id, parsed.data);
    return { output: { componentId: id, status: parsed.data.statusOverride ?? "automatic" } };
});

const schedule = tool(async (input) => {
    const parsed = maintenanceInput.safeParse({
        pageId: input.pageId,
        title: input.title,
        body: word(input.message),
        componentIds: ids(input.componentIds),
        startsAt: word(input.startsAt),
        endsAt: word(input.endsAt),
        notify: input.notify === true
    });
    if (!parsed.success || !(await onPage(parsed.data.pageId, parsed.data.componentIds))) {
        return invalid();
    }
    const saved = await manage.saveMaintenance(parsed.data);
    return { output: { maintenanceId: saved.id } };
});

export const statusMcpTools = {
    status_pages_list: list,
    status_pages_get: get,
    status_pages_open_incident: openIncident,
    status_pages_post_update: postUpdate,
    status_pages_set_component_status: setStatus,
    status_pages_schedule_maintenance: schedule
};
