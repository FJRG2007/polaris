/**
 * Launcher commands that take a value, declared in an app's manifest: "table 4"
 * or "mesa 4" opens the app's own page with the value in it, worded in the
 * reader's language, and only where that page is among what search lists.
 */

import { Package } from "lucide-react";
import { HOST_API } from "@polaris/app-host/version";
import { afterEach, describe, expect, it } from "vitest";
import type { CommandEntry } from "@/lib/search/entries";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { KNOWN_PERMISSIONS } from "@/lib/apps/runtime-catalog";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";
import { APP_LAUNCHER_COMMANDS, launcherCommandEntries } from "@/lib/search/launcher-commands";

const bakery = {
    id: "bakery",
    version: "1.0.0",
    hostApi: HOST_API,
    name: { "en-US": "Bakery" },
    summary: { "en-US": "Run a bakery." },
    description: { "en-US": "Orders and ovens." },
    category: "Productivity",
    permissions: ["bakery.use"],
    permissionDefs: [{ key: "bakery.use", label: { "en-US": "Bake" } }],
    launcherCommands: [
        {
            words: [{ "en-US": "oven", "es-ES": "horno" }],
            label: { "en-US": "Open oven {value}", "es-ES": "Abrir horno {value}" },
            path: "/x/bakery/ovens/{value}"
        },
        { words: [{ "en-US": "loaf" }], label: { "en-US": "Find loaf {value}" }, path: "/x/bakery?loaf={value}" },
        // Another app's page: left out.
        { words: [{ "en-US": "deploy" }], label: { "en-US": "Go {value}" }, path: "/x/deploy?x={value}" }
    ],
    bundle: { file: "bakery.zip", digest: `sha256:${"e".repeat(64)}`, size: 1024 },
    published: "2026-11-28T00:00:00.000Z"
};

const deliver = (apps: unknown[], locale = "en-US") =>
    registerRuntimeApps(
        runtimeViews(readAppCatalog({ schema: 1, kind: "apps", issued: "2026-11-28T00:00:00.000Z", apps }), KNOWN_PERMISSIONS, locale)
    );

const section = (href: string): CommandEntry => ({ id: `section:${href}`, label: "Bakery", group: "Bakery", href, icon: Package });

afterEach(() => deliver([]));

describe("launcher commands with a value", () => {
    it("opens the app's own page with the value, in the reader's language or English", () => {
        deliver([bakery], "es-ES");
        expect(APP_LAUNCHER_COMMANDS.bakery?.map((command) => command.path)).toEqual(["/x/bakery/ovens/{value}", "/x/bakery?loaf={value}"]);
        const navigation = [section("/x/bakery")];
        expect(launcherCommandEntries("horno  Big one", navigation, Package).map((entry) => [entry.label, entry.href])).toEqual([
            ["Abrir horno Big one", "/x/bakery/ovens/Big%20one"]
        ]);
        expect(launcherCommandEntries("OVEN 2", navigation, Package)[0]?.href).toBe("/x/bakery/ovens/2");
        expect(launcherCommandEntries("loaf r&y", navigation, Package)[0]?.href).toBe("/x/bakery?loaf=r%26y");
    });

    it("offers nothing without a value, for another word, or where search does not list the page", () => {
        deliver([bakery]);
        const navigation = [section("/x/bakery")];
        expect(launcherCommandEntries("oven", navigation, Package)).toEqual([]);
        expect(launcherCommandEntries("bread 2", navigation, Package)).toEqual([]);
        expect(launcherCommandEntries("oven 2", [section("/x/other")], Package)).toEqual([]);
        expect(launcherCommandEntries("deploy 2", navigation, Package)).toEqual([]);
    });

    it("forgets a withdrawn app's commands", () => {
        deliver([bakery]);
        deliver([]);
        expect(APP_LAUNCHER_COMMANDS.bakery).toBeUndefined();
    });
});
