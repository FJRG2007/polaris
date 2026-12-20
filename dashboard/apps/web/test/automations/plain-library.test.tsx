// @vitest-environment jsdom

/**
 * The step library in plain words: every node is found by what somebody would
 * type in either language, an app's label loses the app's name said twice, the
 * gallery is one list, and what an automation rarely needs sits behind Advanced.
 */

import { resolve } from "node:path";
import * as core from "@polaris/core";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/session", () => ({ sessionCan: vi.fn() }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: vi.fn() }));

import { MessagesWrapper } from "../setup/i18n";
import { matchesSearch } from "@polaris/ui/automation-add";
import * as catalog from "@/app/(app)/automations/[id]/node-catalog";
import { AdvancedBox } from "@/app/(app)/automations/[id]/advanced-box";
import { filterGallery, galleryCards, type GalleryCard } from "@/app/(app)/automations/gallery";

afterEach(cleanup);

const everyItem = () =>
    catalog
        .catalogGroups({ triggers: true, apps: [...core.APP_EVENT_APPS] })
        .flatMap((group) => group.items);

describe("search words", () => {
    it("exist for every node and preset the catalog lists", () => {
        for (const item of everyItem()) expect(catalog.searchWords(item), item.value).not.toBe("");
    });

    it("find a node by a word of either language", () => {
        const words = (type: string) => catalog.searchWords({ value: type, type });
        expect(matchesSearch("correo", words("core.onEvent#mailReceived"))).toBe(true);
        expect(matchesSearch("inbox", words("core.onEvent#mailReceived"))).toBe(true);
        expect(matchesSearch("temporizador", words("core.schedule"))).toBe(true);
        expect(matchesSearch("corte internet", words("core.connectivity"))).toBe(true);
        expect(matchesSearch("pause", words("core.wait"))).toBe(true);
        expect(matchesSearch("pausa", words("core.wait"))).toBe(true);
    });

    it("needs every word typed, in any order, and ignores accents", () => {
        expect(matchesSearch("  Correo   LLEGA ", "Cuando llega un correo")).toBe(true);
        expect(matchesSearch("llegó correo", "Cuando llega un correo")).toBe(false);
        expect(matchesSearch("correo nas", "Cuando llega un correo")).toBe(false);
        expect(matchesSearch("", "anything")).toBe(false);
        expect(matchesSearch("cámara", "camara")).toBe(true);
    });

    it("uses the preset's words for a preset and the node's for its type", () => {
        const preset = { value: "core.onEvent#nasOffline", type: "core.onEvent" };
        expect(catalog.searchWords(preset)).toContain("nas");
        expect(
            catalog.searchWords({ value: "core.onEvent#unknownPreset", type: "core.onEvent" })
        ).toBe(catalog.SEARCH_WORDS["core.onEvent"]);
    });
});

describe("an app's label under the app's own heading", () => {
    it("drops the app's name said twice and starts with a capital", () => {
        expect(catalog.plainAppLabel("Places: operate a device", "Places")).toBe(
            "Operate a device"
        );
        expect(catalog.plainAppLabel("Lugares: manejar un equipo", "Lugares")).toBe(
            "Manejar un equipo"
        );
    });

    it("keeps a label whose prefix is not the app, or when the app is unknown", () => {
        expect(catalog.plainAppLabel("Note: remember this", "Places")).toBe("Note: remember this");
        expect(catalog.plainAppLabel("Places: at a time", undefined)).toBe("Places: at a time");
        expect(catalog.plainAppLabel("Turn on a light", "Places")).toBe("Turn on a light");
    });
});

describe("the grouping", () => {
    it("lists triggers under where they come from and steps under what they are for", () => {
        const ids = catalog
            .catalogGroups({ triggers: true, apps: ["mail"] })
            .map((group) => group.id);
        expect(ids).toEqual(
            expect.arrayContaining(["basics", "polaris", "mail", "logic", "timing", "send"])
        );
        expect(
            catalog.catalogGroups({ triggers: false, apps: [] }).map((group) => group.id)
        ).not.toContain("basics");
    });

    it("keeps every picked value and stored type as it was", () => {
        expect(catalog.pickedNode("core.onEvent#mailReceived")?.config).toMatchObject({
            name: "mail.received"
        });
        expect(catalog.pickedNode("core.notify")).toEqual({ type: "core.notify" });
    });
});

describe("the gallery", () => {
    const card = (
        key: string,
        app: string | null,
        name: string,
        extra: Partial<GalleryCard> = {}
    ) => ({
        key,
        app,
        name,
        description: `${name} description`,
        ...extra
    });
    const cards = galleryCards({
        builtIn: [card("internetBack", null, "Tell me when the internet comes back")],
        appTemplates: [card("crm.newLead", "crm", "New lead")],
        linked: [
            card("home.autoOff", "home", "Turn off a device left on", {
                href: "/places/devices/automations/new?template=autoOff"
            })
        ]
    });

    it("is one list: built-in, then installed apps', then the ones an app opens", () => {
        expect(cards.map((entry) => entry.key)).toEqual([
            "internetBack",
            "crm.newLead",
            "home.autoOff"
        ]);
        expect(cards[2]!.href).toContain("template=autoOff");
    });

    it("drops a card whose key is already there", () => {
        const twice = galleryCards({ builtIn: cards, appTemplates: cards, linked: [] });
        expect(twice).toHaveLength(3);
    });

    it("searches the name, the description and the app's name", () => {
        const appName = (app: string) => (app === "home" ? "Places" : undefined);
        expect(filterGallery(cards, "internet", appName).map((entry) => entry.key)).toEqual([
            "internetBack"
        ]);
        expect(filterGallery(cards, "places", appName).map((entry) => entry.key)).toEqual([
            "home.autoOff"
        ]);
        expect(filterGallery(cards, "DEVICE left", appName)).toHaveLength(1);
        expect(filterGallery(cards, "   ", appName)).toHaveLength(3);
        expect(filterGallery(cards, "zzz", appName)).toEqual([]);
    });

    it("carries each of Places' templates from its manifest, by the ids Places itself lists", () => {
        const source = readFileSync(
            resolve(__dirname, "../../../places/src/lib/automation-kinds.ts"),
            "utf8"
        );
        const listed = /export const TEMPLATES = \[([^\]]*)\] as const/.exec(source)?.[1] ?? "";
        const ids = [...listed.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
        const manifest = JSON.parse(
            readFileSync(resolve(__dirname, "../../../places/package.json"), "utf8")
        ) as {
            polaris: {
                catalog: {
                    automationTemplateLinks: {
                        key: string;
                        href: string;
                        permission: string;
                        name: Record<string, string>;
                        description: Record<string, string>;
                    }[];
                };
            };
        };
        const links = manifest.polaris.catalog.automationTemplateLinks;
        expect(links.map((link) => link.key)).toEqual(ids);
        for (const link of links) {
            expect(link.href).toBe(`/places/devices/automations/new?template=${link.key}`);
            expect(Object.keys(link.name).sort()).toEqual(["en-US", "es-ES"]);
        }
    });

    it("registers an app's template links in the reader's language, and refuses a path outside the app", () => {
        const word = { name: "Name", description: "Does it." };
        core.registerAppTemplateLinks("demo", [
            {
                key: "ok",
                href: "/demo/new?template=ok",
                permission: "demo.read",
                words: { "en-US": word, "es-ES": { name: "Nombre", description: "Lo hace." } }
            },
            {
                key: "away",
                href: "//evil.example/x",
                permission: "demo.read",
                words: { "en-US": word }
            },
            {
                key: "scheme",
                href: "https://evil.example/x",
                permission: "demo.read",
                words: { "en-US": word }
            },
            { key: "english", href: "/demo/new", permission: "demo.read", words: {} }
        ]);
        expect(core.appTemplateLinks("es-ES").filter((link) => link.app === "demo")).toEqual([
            {
                key: "demo.ok",
                app: "demo",
                href: "/demo/new?template=ok",
                permission: "demo.read",
                name: "Nombre",
                description: "Lo hace."
            }
        ]);
        expect(core.appTemplateLinks("fr-FR").find((link) => link.key === "demo.ok")?.name).toBe(
            "Name"
        );
        core.retainAppTemplateLinks([]);
        expect(core.appTemplateLinks("en-US")).toEqual([]);
    });
});

describe("the Advanced fold", () => {
    it("keeps what it holds out of sight until opened", () => {
        render(
            <AdvancedBox title="Advanced" hint="Rarely needed.">
                <p>Run mode</p>
            </AdvancedBox>,
            { wrapper: MessagesWrapper }
        );
        const button = screen.getByRole("button", { name: /Advanced/ });
        expect(button.getAttribute("aria-expanded")).toBe("false");
        expect(
            screen.getByText("Run mode", { exact: false }).parentElement?.hasAttribute("hidden")
        ).toBe(true);
        fireEvent.click(button);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        expect(screen.getByText("Run mode").parentElement?.hasAttribute("hidden")).toBe(false);
    });

    it("starts open when told something inside is already set", () => {
        render(
            <AdvancedBox title="Finally" defaultOpen>
                <p>A step</p>
            </AdvancedBox>,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("button", { name: /Finally/ }).getAttribute("aria-expanded")).toBe(
            "true"
        );
    });
});
