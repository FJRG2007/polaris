/**
 * The management API, `/api/status-pages/v1/...`. A caller presents a Polaris
 * API key (Account > API keys) that carries `status.manage`. Every body is held
 * to the same schema the screens use, and the same functions do the work.
 *
 * Server-only.
 */

import * as manage from "./manage";
import * as hooks from "./webhooks";
import * as metrics from "./metrics";
import { metricInput, pointInput } from "../model/metrics";
import { host } from "@polaris/app-host";
import { StatusRefusal } from "./outcome";
import { webhookInput } from "../model/hooks";
import * as subscriptions from "./subscriptions";
import { normalizeDestination, PUBLIC_CHANNELS } from "../model/subscriptions";
import {
    componentInput,
    incidentEditInput,
    incidentInput,
    incidentUpdateInput,
    maintenanceInput,
    pageInput
} from "../model/schemas";
import { z } from "zod";

const PER_MINUTE = 120;
const MAX_BODY = 64 * 1024;

export type Method = "GET" | "POST" | "PATCH" | "DELETE";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
const fail = (status: number, error: string) => json({ error }, status);

class BadInput extends Error {
    constructor(readonly fields: string[]) {
        super("invalid");
    }
}

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
        throw new BadInput(parsed.error.issues.map((issue) => issue.path.join(".")));
    }
    return parsed.data;
}

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
    if (request.method === "GET" || request.method === "DELETE") return {};
    const text = await request.text();
    if (text.length > MAX_BODY) throw new BadInput(["body"]);
    try {
        const value: unknown = JSON.parse(text || "{}");
        if (value && typeof value === "object" && !Array.isArray(value)) {
            return value as Record<string, unknown>;
        }
    } catch {
        // Said below.
    }
    throw new BadInput(["body"]);
}

const uuid = z.string().uuid();
const subscriber = z.object({ channel: z.enum(PUBLIC_CHANNELS), destination: z.string().max(2000) });

/** A page's own collections, listed from its detail. */
const COLLECTIONS = ["components", "groups", "incidents", "maintenance", "templates"] as const;

async function onPage(
    method: Method,
    pageId: string,
    resource: string | undefined,
    body: Record<string, unknown>,
    userId: string
): Promise<Response> {
    if (!resource) {
        if (method === "GET") return json(await manage.pageDetail(pageId));
        if (method === "DELETE") {
            await manage.deletePage(pageId);
            return json({});
        }
        if (method === "PATCH") {
            const current = await manage.pageDetail(pageId);
            const next = parse(pageInput, { ...current, ...body });
            return json(await manage.savePage(pageId, next, userId));
        }
        return fail(405, "method");
    }
    if (resource === "subscribers") {
        if (method === "GET") return json(await subscriptions.listSubscribers(pageId, null));
        const input = parse(subscriber, body);
        const destination = normalizeDestination(input.channel, input.destination);
        if (!destination) throw new BadInput(["destination"]);
        await subscriptions.addSubscriber({ ...input, pageId, destination }, "en-US");
        return json({}, 201);
    }
    if (resource === "metrics") {
        if (method === "GET") return json({ items: await metrics.listMetrics(pageId) });
        return json(await metrics.saveMetric(null, parse(metricInput, { ...body, pageId })), 201);
    }
    if (resource === "webhooks") {
        if (method === "GET") return json({ items: await hooks.listWebhooks(pageId) });
        return json(await hooks.addWebhook(parse(webhookInput, { ...body, pageId })), 201);
    }
    const collection = COLLECTIONS.find((name) => name === resource);
    if (!collection) return fail(404, "notFound");
    const detail = await manage.pageDetail(pageId);
    if (method === "GET") return json({ items: detail[collection] });
    if (method !== "POST") return fail(405, "method");
    const input = { ...body, pageId };
    if (collection === "components") {
        return json(await manage.addComponent(parse(componentInput, input)), 201);
    }
    if (collection === "incidents" || collection === "maintenance") {
        // Components named must be this page's.
        const known = new Set(detail.components.map((component) => component.id));
        const named = (body.componentIds ?? []) as unknown;
        if (Array.isArray(named) && named.some((id) => !known.has(id as string))) {
            throw new BadInput(["componentIds"]);
        }
        return json(
            collection === "incidents"
                ? await manage.openIncident(parse(incidentInput, input))
                : await manage.saveMaintenance(parse(maintenanceInput, input)),
            201
        );
    }
    return fail(405, "method");
}

/** One thing by its id: `items/<resource>/<id>`. The page is read from it. */
async function onItem(
    method: Method,
    resource: string,
    id: string,
    body: Record<string, unknown>
): Promise<Response> {
    // A point is the one thing posted to a metric itself.
    if (resource === "metrics" && method === "POST") {
        const point = parse(pointInput, body);
        await metrics.addPoint(id, point.value, point.at);
        return json({}, 201);
    }
    const { pagesOf } = await import("./page-access");
    const target =
        resource === "components"
            ? { components: [id] }
            : resource === "incidents"
              ? { incident: id }
              : resource === "maintenance"
                ? { maintenance: id }
                : null;
    if (!target) return fail(404, "notFound");
    const [pageId] = await pagesOf([target]);
    if (!pageId) return fail(404, "notFound");
    if (method === "DELETE") {
        if (resource === "components") await manage.deleteComponent(id);
        else if (resource === "incidents") await manage.deleteIncident(id);
        else await manage.deleteMaintenance(id);
        return json({});
    }
    const detail = await manage.pageDetail(pageId);
    if (resource === "incidents" && method === "POST") {
        const input = parse(incidentUpdateInput, { ...body, incidentId: id });
        await manage.postIncidentUpdate(input);
        return json({}, 201);
    }
    if (method !== "PATCH") return fail(405, "method");
    if (resource === "components") {
        const current = detail.components.find((entry) => entry.id === id);
        await manage.updateComponent(id, parse(componentInput, { ...current, ...body, pageId }));
    } else if (resource === "incidents") {
        const current = detail.incidents.find((entry) => entry.id === id);
        if (!current) return fail(404, "notFound");
        await manage.editIncident(parse(incidentEditInput, { ...current, ...body, id }));
    } else {
        const current = detail.maintenance.find((entry) => entry.id === id);
        if (!current) return fail(404, "notFound");
        await manage.saveMaintenance(
            parse(maintenanceInput, { ...current, ...body, pageId }),
            id
        );
    }
    return json({});
}

/**
 * `path` is what follows `v1`: `pages`, `pages/<id>`, `pages/<id>/<resource>`
 * or `items/<resource>/<id>`.
 */
export async function handleApi(request: Request, path: readonly string[]): Promise<Response> {
    const principal = await host.apiKeyAuth.authenticateApiKey(request);
    if (!principal) return fail(401, "unauthorized");
    if (!principal.scopes.includes("status.manage")) return fail(403, "forbidden");
    const limit = await host.rateLimitService.rateLimit(
        `status.api:${principal.keyId}`,
        PER_MINUTE,
        60_000
    );
    if (!limit.ok) return fail(429, "rateLimited");
    const method = request.method as Method;
    try {
        const body = await bodyOf(request);
        const [root, second, third] = path;
        if (root === "pages" && !second) {
            if (method === "GET") return json({ items: await manage.listPages() });
            if (method !== "POST") return fail(405, "method");
            const input = parse(pageInput, body);
            return json(await manage.savePage(null, input, principal.userId), 201);
        }
        if (root === "pages" && uuid.safeParse(second).success) {
            return await onPage(method, second!, third, body, principal.userId);
        }
        if (root === "items" && second && uuid.safeParse(third).success) {
            return await onItem(method, second, third!, body);
        }
        return fail(404, "notFound");
    } catch (caught) {
        if (caught instanceof BadInput) return json({ error: "invalid", fields: caught.fields }, 422);
        if (caught instanceof StatusRefusal) return fail(409, caught.message);
        console.error("polaris: status API request failed:", caught);
        return fail(500, "failed");
    }
}
