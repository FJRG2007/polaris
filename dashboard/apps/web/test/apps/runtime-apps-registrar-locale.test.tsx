// @vitest-environment node
/**
 * An app's name follows the person looking at it. The server's catalog is one
 * for every request, so a page rendered for a Spanish reader must never write
 * Spanish names into it: that named "Calendario" and "Hosting juegos" in the
 * automations editor of an English reader (docs/bugs).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";

const registered = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("@/lib/apps/runtime-apps", () => ({
    registerRuntimeApps: (views: { name: string }[]) =>
        registered.calls.push(views.map((view) => view.name))
}));
vi.mock("@/lib/apps/app-integrations", () => ({ registerAppIntegrations: () => undefined }));

const { RuntimeAppsRegistrar } = await import("@/components/app-bundles/runtime-apps-registrar");

const view = (name: string) => ({ id: "calendar", name }) as never;

afterEach(() => {
    registered.calls = [];
});

describe("the runtime apps registrar on the server", () => {
    it("writes nothing into the process-wide catalog, whatever the reader's language", () => {
        renderToString(
            <RuntimeAppsRegistrar apps={[view("Calendar")]} localized={[view("Calendario")]} />
        );
        expect(registered.calls).toEqual([]);
    });
});
