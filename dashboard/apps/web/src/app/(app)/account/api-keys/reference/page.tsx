/**
 * API reference (/account/api-keys/reference): every route a key can call, read
 * from the same lists the OpenAPI document is built from - Polaris's own, known
 * at build time, and those of each installed app (`appApiRoutes`, read from the
 * cached install presence). The other read is the API's own hostname, one
 * setting, so the examples name the address a key is meant to be used on.
 */

import type { ZodTypeAny } from "zod";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { requireUser } from "@/lib/session";
import { isOptional, toJsonSchema } from "@/lib/api-docs/json-schema";
import { DOCUMENTED_ROUTES } from "@/lib/api-docs/routes";
import { publicApiPath } from "@/lib/api-addresses";
import { workingApiUrl } from "@/lib/api-host-status";
import { referenceCopy } from "@/lib/api-docs/reference-copy";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { ApiReferenceView, type ReferenceEntry } from "./api-reference-view";
import { appReferenceEntries } from "./app-entries";
import { operationId, exampleOf, PLACEHOLDER_KEY } from "@/lib/api-docs/openapi";

export const dynamic = "force-dynamic";

function entries(t: NamespaceTranslator<"account">): ReferenceEntry[] {
    return DOCUMENTED_ROUTES.map((route) => {
        const id = operationId(route);
        const copy = referenceCopy(t, route, id);
        const query = Object.entries((route.query?.shape ?? {}) as Record<string, ZodTypeAny>);
        const parameters = [
            ...Object.entries(route.params ?? {}).map(([name, schema]) => ({
                name,
                where: "path" as const,
                schema: toJsonSchema(schema)
            })),
            ...query.map(([name, schema]) => ({
                name,
                where: "query" as const,
                schema: toJsonSchema(schema)
            })),
            ...Object.entries(route.binaryBody?.headers ?? {}).map(([name, description]) => ({
                name,
                where: "header" as const,
                schema: { type: "string", description }
            }))
        ].map((parameter) => ({
            name: parameter.name,
            where: parameter.where,
            required:
                parameter.where === "path" ||
                (parameter.where === "query" && !isOptional(route.query!.shape[parameter.name]!)),
            type: describeType(parameter.schema),
            description: copy.parameter(
                parameter.name,
                typeof parameter.schema.description === "string"
                    ? parameter.schema.description
                    : null
            )
        }));
        const body = route.body ? toJsonSchema(route.body) : null;
        return {
            id,
            method: route.method,
            path: route.path,
            tag: copy.tag,
            summary: copy.summary,
            description: copy.description,
            changes: route.changes,
            parameters,
            body: body ? JSON.stringify(body, null, 2) : null,
            bodyExample: body ? JSON.stringify(exampleOf(body)) : null,
            binaryType: route.binaryBody?.contentType ?? null,
            responses: Object.entries(route.responses).map(([status, response]) => ({
                status: Number(status),
                description: copy.response(status, response.description),
                schema: response.schema
                    ? JSON.stringify(toJsonSchema(response.schema), null, 2)
                    : null,
                text: Boolean(response.text)
            }))
        };
    });
}

/** A one-word type for a parameter row: integer 1-5000, one of a | b, uuid. */
function describeType(schema: Record<string, unknown>): string {
    if (Array.isArray(schema.enum)) return schema.enum.join(" | ");
    if (schema.format === "uuid") return "uuid";
    const type = typeof schema.type === "string" ? schema.type : "string";
    if (typeof schema.minimum === "number" && typeof schema.maximum === "number")
        return `${type} ${schema.minimum}-${schema.maximum}`;
    return type;
}

export default async function ApiReferencePage() {
    await requireUser();
    // The API's own hostname is read beside the rest: the examples are built on
    // it when there is one, and drawing them on the dashboard's first would hand
    // out the wrong address for a moment.
    const [t, locale, { appApiRoutes }, { heldRuntimeAppViews }, apiBase] = await Promise.all([
        getTranslations("account"),
        getLocale(),
        import("@/lib/app-extensions/registry"),
        import("@/lib/apps/runtime-catalog"),
        workingApiUrl()
    ]);
    // The installed apps' own routes, each under the app's name in the reader's language.
    const apps = await appApiRoutes().catch(() => []);
    const names = new Map(heldRuntimeAppViews(locale).map((view) => [view.id, view.name]));
    const own = entries(t).map((entry) => ({ ...entry, path: publicApiPath(entry.path, Boolean(apiBase)) }));
    const fromApps = appReferenceEntries(t, apps, (app) => names.get(app) ?? app, DOCUMENTED_ROUTES);
    return <ApiReferenceView entries={[...own, ...fromApps]} placeholder={PLACEHOLDER_KEY} apiBase={apiBase} />;
}
