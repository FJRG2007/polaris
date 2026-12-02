/**
 * The API reference screen lists an installed app's own routes (BUG-0231 part
 * 4), from the same `appApiRoutes` the OpenAPI document adds them from: under
 * the app's name, worded by each route's summary, with the scope a key needs,
 * in every locale; and not at all once the app is uninstalled.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ installed: new Set<string>() }));

vi.mock("@/lib/app-extensions/installed", async () => {
    const { hospitalityApiRoutes } = await import("@polaris-app/hospitality/src/lib/api-reference");
    return {
        installedExtensions: () => [
            { id: "hospitality", apiRoutes: async () => hospitalityApiRoutes },
            // An app declaring a route outside its own address and scope: never listed.
            { id: "bakery", apiRoutes: async () => [{ method: "GET", path: "/api/v1/me", summary: "Not its own", scope: "bakery.read", changes: false }] }
        ]
    };
});
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async (id: string) => state.installed.has(id) }));

import { translatorFor } from "@/lib/i18n/translate";
import { DOCUMENTED_ROUTES } from "@/lib/api-docs/routes";
import { appApiRoutes } from "@/lib/app-extensions/registry";
import { appOperationId, buildOpenApi } from "@/lib/api-docs/openapi";
import { hospitalityApiRoutes } from "@polaris-app/hospitality/src/lib/api-reference";
import { appReferenceEntries } from "@/app/(app)/account/api-keys/reference/app-entries";

beforeEach(() => state.installed.clear());

describe("an installed app's routes on the API reference", () => {
    it("lists them only while the app is installed, as the OpenAPI document does", async () => {
        const t = translatorFor("en-US", "account");
        expect(appReferenceEntries(t, await appApiRoutes(), (app) => app)).toEqual([]);

        state.installed.add("hospitality");
        state.installed.add("bakery");
        const apps = await appApiRoutes();
        expect(apps.map((entry) => entry.app)).toEqual(["hospitality"]);
        const entries = appReferenceEntries(t, apps, () => "Restaurant", DOCUMENTED_ROUTES);
        expect(entries).toHaveLength(hospitalityApiRoutes.length);

        const document = buildOpenApi("https://polaris.example", undefined, apps) as {
            paths: Record<string, Record<string, { operationId: string; summary: string }>>;
        };
        for (const entry of entries) {
            const operation = document.paths[entry.path]?.[entry.method.toLowerCase()];
            expect(operation?.operationId).toBe(entry.id);
            expect(operation?.summary).toBe(entry.summary);
        }
    });

    it("words each route by its summary, under the app's name, with the scope it needs", async () => {
        state.installed.add("hospitality");
        const apps = await appApiRoutes();
        const route = hospitalityApiRoutes[0]!;
        const english = appReferenceEntries(translatorFor("en-US", "account"), apps, () => "Restaurant");
        expect(english[0]).toMatchObject({
            id: appOperationId(route),
            method: route.method,
            path: route.path,
            tag: "Restaurant",
            summary: route.summary,
            description: `Needs the ${route.scope} scope.`,
            changes: route.changes
        });
        expect(english[0]!.responses.map((response) => response.status)).toEqual([200, 400, 401, 403, 404, 429]);

        const spanish = appReferenceEntries(translatorFor("es-ES", "account"), apps, () => "Restaurante");
        expect(spanish[0]!.description).toBe(`Necesita el permiso ${route.scope}.`);
        // Every error in the reader's words, never the English ("OK" reads the same in both).
        spanish[0]!.responses
            .slice(1)
            .forEach((response, index) => expect(response.description).not.toBe(english[0]!.responses[index + 1]!.description));
        const withPath = english.find((entry) => entry.path.includes("{"));
        if (withPath) expect(withPath.parameters.every((parameter) => parameter.where === "path" && parameter.required)).toBe(true);
    });

    it("never lists one over a route Polaris documents itself", () => {
        const own = DOCUMENTED_ROUTES[0]!;
        const entries = appReferenceEntries(
            translatorFor("en-US", "account"),
            [{ app: "hospitality", routes: [{ method: own.method, path: own.path, summary: "Shadow", scope: "hospitality.read", changes: false }] }],
            () => "Restaurant",
            DOCUMENTED_ROUTES
        );
        expect(entries).toEqual([]);
    });
});
