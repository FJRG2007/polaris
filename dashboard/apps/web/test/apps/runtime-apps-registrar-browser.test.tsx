// @vitest-environment jsdom
/**
 * In the browser the registrar first registers the English catalog the server
 * rendered with, so hydration matches, then the reader's own words.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const registered = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("@/lib/apps/runtime-apps", () => ({
    registerRuntimeApps: (views: { name: string }[]) =>
        registered.calls.push(views.map((view) => view.name))
}));
vi.mock("@/lib/apps/app-integrations", () => ({ registerAppIntegrations: () => undefined }));

const { RuntimeAppsRegistrar } = await import("@/components/app-bundles/runtime-apps-registrar");

const view = (name: string) => ({ id: "calendar", name }) as never;

afterEach(() => {
    cleanup();
    registered.calls = [];
});

describe("the runtime apps registrar in the browser", () => {
    it("registers the English catalog, then the reader's language", () => {
        render(<RuntimeAppsRegistrar apps={[view("Calendar")]} localized={[view("Calendario")]} />);
        expect(registered.calls[0]).toEqual(["Calendar"]);
        expect(registered.calls.at(-1)).toEqual(["Calendario"]);
    });

    it("keeps the English catalog for an English reader", () => {
        render(<RuntimeAppsRegistrar apps={[view("Calendar")]} />);
        expect(registered.calls.every((names) => names[0] === "Calendar")).toBe(true);
    });
});
