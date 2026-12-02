/**
 * The reference screen's entries for the routes installed apps declare
 * (`AppExtension.apiRoutes`), from the same list the OpenAPI document adds
 * them from: each under its app's name, worded by the route's own summary,
 * with the scope a key needs. An app that is not installed declares none, so
 * its routes are not listed. Pure, so the tests can walk it.
 */

import type { ReferenceEntry } from "./api-reference-view";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { AppApiRoutes } from "@/lib/app-extensions/registry";
import { appOperationId, COMMON_ERRORS, pathParams } from "@/lib/api-docs/openapi";

/**
 * One entry per app route, after Polaris's own; one over a path and method
 * Polaris documents itself is left out, as the OpenAPI document does.
 * `appName` names an app in the reader's language.
 */
export function appReferenceEntries(
    t: NamespaceTranslator<"account">,
    apps: readonly AppApiRoutes[],
    appName: (app: string) => string,
    taken: readonly { readonly method: string; readonly path: string }[] = []
): ReferenceEntry[] {
    const seen = new Set(taken.map((route) => `${route.method.toUpperCase()} ${route.path}`));
    const statuses = { 200: t("apiKeys.reference.statuses.200"), ...Object.fromEntries(
        Object.keys(COMMON_ERRORS).map((status) => [status, t(`apiKeys.reference.commonErrors.${status}` as "apiKeys.reference.commonErrors.400")])
    ) } as Record<string, string>;
    return apps.flatMap(({ app, routes }) => {
        const tag = appName(app);
        return routes.flatMap((route): ReferenceEntry[] => {
            const key = `${route.method} ${route.path}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [
                {
                    id: appOperationId(route),
                    method: route.method,
                    path: route.path,
                    tag,
                    summary: route.summary,
                    description: t("apiKeys.reference.needsScope", { scope: route.scope }),
                    changes: route.changes,
                    parameters: pathParams(route.path).map((name) => ({
                        name,
                        where: "path" as const,
                        required: true,
                        type: "string",
                        description: null
                    })),
                    body: null,
                    bodyExample: null,
                    binaryType: null,
                    responses: Object.entries(statuses).map(([status, description]) => ({
                        status: Number(status),
                        description,
                        schema: null,
                        text: false
                    }))
                }
            ];
        });
    });
}
